/**
 * Retransmission from the server: recent RTP packets of each streamer are kept (still
 * encrypted, byte for byte) and resent straight to the viewer that NACKs them, instead of
 * making the streamer resend to the whole room.
 */

const RTPFB = 205;
const FMT_NACK = 1;

/** Packets kept per SSRC: about 2 s at 8 Mbps. */
const CACHE_SIZE = 2048;
/** A repeated NACK for the same packet within this window is already being answered. */
const RESEND_GAP_MS = 20;
/** Per viewer: a congested link must not be flooded by its own retransmissions. */
const MAX_RESENDS_PER_SEC = 500;

export class RtpCache {
    private bySsrc = new Map<number, { seq: number; msg: Buffer; }[]>();

    put(ssrc: number, seq: number, msg: Buffer): void {
        let ring = this.bySsrc.get(ssrc);
        if (!ring) this.bySsrc.set(ssrc, ring = new Array(CACHE_SIZE));
        ring[seq % CACHE_SIZE] = { seq, msg };
    }

    get(ssrc: number, seq: number): Buffer | undefined {
        const hit = this.bySsrc.get(ssrc)?.[seq % CACHE_SIZE];
        return hit?.seq === seq ? hit.msg : undefined;
    }
}

export class ResendLimiter {
    private last = new Map<string, number>();
    private windowStart = 0;
    private count = 0;

    allow(ssrc: number, seq: number, now: number): boolean {
        if (now - this.windowStart >= 1000) {
            this.windowStart = now;
            this.count = 0;
            for (const [k, t] of this.last) if (now - t >= RESEND_GAP_MS) this.last.delete(k);
        }
        const key = `${ssrc}:${seq}`;
        if (now - (this.last.get(key) ?? -Infinity) < RESEND_GAP_MS) return false;
        if (this.count >= MAX_RESENDS_PER_SEC) return false;
        this.last.set(key, now);
        this.count++;
        return true;
    }
}

function buildNack(head: Buffer, seqs: number[]): Buffer {
    const items: { pid: number; blp: number; }[] = [];
    for (const seq of seqs) {
        const cur = items[items.length - 1];
        const gap = cur ? (seq - cur.pid) & 0xffff : 0;
        if (cur && gap >= 1 && gap <= 16) cur.blp |= 1 << (gap - 1);
        else items.push({ pid: seq, blp: 0 });
    }
    const b = Buffer.alloc(12 + items.length * 4);
    head.copy(b, 0, 0, 12); // V/FMT, PT, sender and media SSRC
    b[0] &= ~0x20; // no padding
    b.writeUInt16BE(b.length / 4 - 1, 2);
    items.forEach((it, i) => {
        b.writeUInt16BE(it.pid, 12 + i * 4);
        b.writeUInt16BE(it.blp, 14 + i * 4);
    });
    return b;
}

/**
 * Walks a decrypted compound RTCP packet calling `serve` for each NACKed packet. Returns
 * what the streamer still has to see (NACKs only for what was not served), the same buffer
 * when there was no NACK, or null when nothing is left.
 */
export function serveNacks(rtcp: Buffer, serve: (ssrc: number, seq: number) => boolean): Buffer | null {
    const out: Buffer[] = [];
    let touched = false;
    let o = 0;
    while (o + 4 <= rtcp.length) {
        const len = (rtcp.readUInt16BE(o + 2) + 1) * 4;
        if ((rtcp[o] >> 6) !== 2 || o + len > rtcp.length) return rtcp; // malformed: relay untouched
        const part = rtcp.subarray(o, o + len);
        o += len;
        if (part[1] !== RTPFB || (part[0] & 0x1f) !== FMT_NACK || len < 16) { out.push(part); continue; }
        touched = true;
        const ssrc = part.readUInt32BE(8);
        const missing: number[] = [];
        const end = len - (part[0] & 0x20 ? part[len - 1] : 0);
        for (let i = 12; i + 4 <= end; i += 4) {
            const pid = part.readUInt16BE(i);
            const blp = part.readUInt16BE(i + 2);
            if (!serve(ssrc, pid)) missing.push(pid);
            for (let bit = 0; bit < 16; bit++) {
                if (!(blp & (1 << bit))) continue;
                const seq = (pid + bit + 1) & 0xffff;
                if (!serve(ssrc, seq)) missing.push(seq);
            }
        }
        if (missing.length) out.push(buildNack(part, missing));
    }
    if (!touched) return rtcp;
    return out.length ? Buffer.concat(out) : null;
}
