// Resumo das estatísticas de mídia do Discord para os logs e para o discord_media_watch. Sem imports do Vencord.
const WATCH_FIELDS = /^ssrc$|^ping$|^jitter$|bitrate|frameRate|frames|resolution|quality|bytes|packets|fractionLost|nack|pli|codec|roundTrip|available|FailureCount|decryptionFailures|MissingKey/i;
// Só do próprio microfone: quem mais falou na call não interessa ao diagnóstico.
const OWN_AUDIO_FIELDS = /^audio(Level|Detected)$/;

type View = Record<string, unknown>;

function pick(value: unknown, own: boolean): View | null {
    if (!value || typeof value !== "object") return null;
    const out: View = { type: (value as View).type };
    for (const [k, v] of Object.entries(value)) {
        if (WATCH_FIELDS.test(k) || (own && OWN_AUDIO_FIELDS.test(k))) out[k] = v;
    }
    return out;
}

/** `rtp.outbound` é uma lista, mas `rtp.inbound` é um objeto { userId: [streams] }. */
export function summarizeStats(stats: any): { transport: View | null; outbound: (View | null)[]; inbound: Record<string, (View | null)[]>; } {
    const inbound: Record<string, (View | null)[]> = {};
    for (const [userId, streams] of Object.entries(stats?.rtp?.inbound ?? {})) {
        inbound[userId] = (Array.isArray(streams) ? streams : [streams]).map(s => pick(s, false));
    }
    return {
        transport: pick(stats?.transport, false),
        outbound: ((stats?.rtp?.outbound ?? []) as unknown[]).map(s => pick(s, true)),
        inbound,
    };
}
