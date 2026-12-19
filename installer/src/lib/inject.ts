import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";

import { bundledDistDir, installerCliName, installerCliUrl, userDataDir } from "./paths.js";

export function ensureBundledDist(): void {
    const src = bundledDistDir();
    if (!existsSync(src) || readdirSync(src).length === 0) {
        throw new Error(
            app.isPackaged
                ? "Bundle do Vencord ausente neste app. Reinstale a partir do .dmg/.exe/.AppImage oficial."
                : "vencord-dist ausente. Gere o bundle: `npm run build:vencord` "
                  + "(ou aponte FRD_VENCORD_DIST para um Vencord/dist já compilado).",
        );
    }
    const dest = join(userDataDir(), "dist");
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    cpSync(src, dest, { recursive: true });
}

/** Com uma cópia local disponível, não espera a rede além disto. */
const CLI_REFRESH_TIMEOUT_MS = 30_000;

/**
 * Baixa sempre a versão mais recente do CLI (as correções dele não dependem de release nossa).
 * A cópia da pasta temporária só serve de reserva quando o download falha (ex.: sem rede).
 */
export async function downloadInstallerCli(): Promise<string> {
    const dir = join(app.getPath("temp"), "frd-golive");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, installerCliName());
    const partial = `${file}.download`;
    const hasCopy = existsSync(file);

    try {
        const res = await fetch(installerCliUrl(), hasCopy ? { signal: AbortSignal.timeout(CLI_REFRESH_TIMEOUT_MS) } : {});
        if (!res.ok) throw new Error(`download do instalador falhou (${res.status})`);
        // Grava ao lado e renomeia: um download interrompido nunca vira a cópia usada.
        writeFileSync(partial, Buffer.from(await res.arrayBuffer()));
        if (process.platform !== "win32") chmodSync(partial, 0o755);
        renameSync(partial, file);
    } catch (err) {
        rmSync(partial, { force: true });
        if (!hasCopy) throw err;
        console.warn("Não deu para atualizar o CLI do Vencord; usando a cópia local.", err);
    }
    return file;
}

export type InjectFailure = "mac-full-disk" | "no-discord" | "failed";

/** Falha do instalador do Vencord, já com o motivo entendido (a UI orienta a pessoa). */
export class InjectError extends Error {
    constructor(message: string, readonly reason: InjectFailure, readonly detail: string) {
        super(message);
    }
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const TAIL_LINES = 40;

function explain(code: number | null, output: string): InjectError {
    const lines = output.replace(ANSI, "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const detail = lines.slice(-TAIL_LINES).join("\n");
    // macOS: o Discord novo fica em ~/Library/Application Support/discord, pasta protegida
    // (dados de outro app). Sem Acesso Total ao Disco o CLI nem lista a pasta → "No Discord install found".
    if (process.platform === "darwin" && /operation not permitted/i.test(output)) {
        return new InjectError(
            "O macOS bloqueou o acesso aos arquivos do Discord. Libere o Acesso Total ao Disco para o FRD GoLive e reabra o app.",
            "mac-full-disk",
            detail,
        );
    }
    if (/no discord install found/i.test(output)) {
        return new InjectError(
            "Discord não encontrado neste computador. Instale o Discord (e abra-o uma vez) antes de aplicar.",
            "no-discord",
            detail,
        );
    }
    const last = [...lines].reverse().find(l => /error|fail|erro/i.test(l)) ?? lines.at(-1);
    return new InjectError(
        `o instalador saiu com código ${code}${last ? `: ${last}` : ""} (feche o Discord e tente de novo)`,
        "failed",
        detail,
    );
}

export function runInject(cliPath: string, opts: { branch?: string; location?: string; } = {}): Promise<void> {
    const branch = opts.branch || process.env.FRD_DISCORD_BRANCH || "auto";
    const args = ["-install", "-branch", branch];
    if (opts.location) args.push("-location", opts.location);

    return new Promise((resolve, reject) => {
        const child = spawn(cliPath, args, {
            env: {
                ...process.env,
                VENCORD_USER_DATA_DIR: userDataDir(),
                VENCORD_DEV_INSTALL: "1",
            },
            stdio: ["ignore", "pipe", "pipe"],
        });
        // Guarda a saída (para explicar a falha) e continua mostrando no console do app.
        let output = "";
        const keep = (chunk: Buffer, to: NodeJS.WriteStream) => {
            const text = chunk.toString();
            output = (output + text).slice(-64 * 1024);
            try { to.write(text); } catch { /* app sem console (Windows empacotado) */ }
        };
        child.stdout.on("data", (c: Buffer) => keep(c, process.stdout));
        child.stderr.on("data", (c: Buffer) => keep(c, process.stderr));
        child.on("close", code => (code === 0 ? resolve() : reject(explain(code, output))));
        child.on("error", reject);
    });
}
