import { showNotice } from "@api/Notices";
import { Alerts, Parser, useEffect, useState } from "@webpack/common";

import { settings } from "./settings";

import type { ReleaseCheck, ReleaseInfo } from "./types";
import { compareVersions, FRD_REPO, FRD_VERSION } from "./version";

// Avisa quando há uma versão nova do FRD GoLive nas releases do GitHub: um modal com
// os changelogs (markdown das releases) + a faixa de aviso no topo do Discord.

const FIRST_CHECK_MS = 20_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const RELEASES_PAGE = `https://github.com/${FRD_REPO}/releases/latest`;
const AUTO_OPEN_SECONDS = 5;

interface ReleaseHelper {
    releasesFetch(): Promise<ReleaseCheck>;
    /** Ausente num main antigo (Ctrl+R sem reiniciar o Discord). */
    openInstaller?(): Promise<boolean>;
}

let firstTimer: ReturnType<typeof setTimeout> | null = null;
let everyTimer: ReturnType<typeof setInterval> | null = null;
let shownTag = "";

function getHelper(): ReleaseHelper | null {
    const helpers = (window as { VencordNative?: { pluginHelpers?: Record<string, unknown>; }; })
        .VencordNative?.pluginHelpers;
    const helper = helpers?.FRDGoLive as Partial<ReleaseHelper> | undefined;
    // Renderer novo com main antigo (Ctrl+R sem reiniciar o Discord): só checa depois de reiniciar.
    return typeof helper?.releasesFetch === "function" ? helper as ReleaseHelper : null;
}

function openExternal(url: string): void {
    const native = (window as { VencordNative?: { native?: { openExternal?(u: string): Promise<void>; }; }; })
        .VencordNative?.native;
    if (native?.openExternal) void native.openExternal(url);
    else window.open(url, "_blank");
}

/** Markdown do GitHub → o que o parser do Discord entende bem. */
function toDiscordMarkdown(release: ReleaseInfo): string {
    const body = release.body
        .replace(/\r\n/g, "\n")
        .replace(/<!--[\s\S]*?-->/g, "")
        // títulos da release viram subtítulos (o título de cada versão é o ##)
        .replace(/^#{1,6}\s+/gm, "### ")
        // links de PR/issue longos → [#48](url)
        .replace(/(?<!\()https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/(\d+)/g, (url, n) => `[#${n}](${url})`)
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    const date = release.publishedAt ? ` — ${new Date(release.publishedAt).toLocaleDateString()}` : "";
    return `## ${release.name}${date}\n${body || "_Sem notas para esta versão._"}`;
}

function renderMarkdown(md: string): React.ReactNode {
    try {
        return Parser.parse(md, false, { allowLinks: true, allowHeading: true, allowList: true });
    } catch {
        return <pre style={{ whiteSpace: "pre-wrap" }}>{md}</pre>;
    }
}

/**
 * Abre o instalador (frdgolive://update), que se atualiza e reaplica a modificação.
 * Sem o protocolo registrado (installer antigo/ausente) abre a página da release.
 */
async function openUpdate(url: string): Promise<"installer" | "page"> {
    const opened = await getHelper()?.openInstaller?.().catch(() => false);
    if (opened) return "installer";
    openExternal(url);
    return "page";
}

type OpenState = "idle" | "opening" | "installer" | "page";

function UpdateBody({ changelog, url, auto }: { changelog: string; url: string; auto: boolean; }) {
    const [left, setLeft] = useState(auto ? AUTO_OPEN_SECONDS : -1);
    const [opened, setOpened] = useState<OpenState>("idle");

    useEffect(() => {
        if (left < 0) return;
        if (left === 0) {
            setLeft(-1);
            setOpened("opening");
            void openUpdate(url).then(setOpened);
            return;
        }
        const t = setTimeout(() => setLeft(left - 1), 1000);
        return () => clearTimeout(t);
    }, [left]);

    let status: React.ReactNode = null;
    if (left > 0) {
        status = (
            <>
                Abrindo o instalador para atualizar em <b>{left}s</b>…{" "}
                <a role="button" onClick={() => setLeft(-1)}>Cancelar</a>
            </>
        );
    } else if (opened === "opening") status = "Abrindo o instalador…";
    else if (opened === "installer") status = "Instalador aberto: ele baixa a versão nova e reaplica a modificação. Reinicie o Discord quando terminar.";
    else if (opened === "page") status = "Instalador não encontrado: abrimos a página da versão nova. Baixe, instale e rode-o.";

    return (
        <div>
            <p style={{ marginBottom: 8 }}>
                Você está na versão <b>v{FRD_VERSION.replace(/^v/, "")}</b>. O instalador do FRD GoLive baixa a
                versão nova e atualiza o Discord — versões antigas podem parar de transmitir.
            </p>
            {status && <p style={{ marginBottom: 8 }}>{status}</p>}
            <div
                style={{
                    maxHeight: "min(220px, 30vh)",
                    overflowY: "auto",
                    padding: "8px 12px",
                    borderRadius: 8,
                    background: "var(--background-secondary, rgba(0, 0, 0, 0.15))",
                    border: "1px solid var(--background-modifier-accent, rgba(127, 127, 127, 0.2))",
                    fontSize: 14,
                    scrollbarWidth: "thin",
                    overflowWrap: "anywhere",
                }}
            >
                {renderMarkdown(changelog)}
            </div>
        </div>
    );
}

function showUpdate(newer: ReleaseInfo[]): void {
    const latest = newer[0];
    const url = latest.url || RELEASES_PAGE;
    const download = () => void openUpdate(url);
    const changelog = newer.map(toDiscordMarkdown).join("\n\n");

    Alerts.show({
        title: `Atualização do FRD GoLive disponível (${latest.tag})`,
        body: <UpdateBody changelog={changelog} url={url} auto={settings.store.autoInstallUpdate !== false} />,
        confirmText: "Atualizar agora",
        cancelText: "Depois",
        onConfirm: download,
    });

    showNotice({
        message: `Há uma versão nova do FRD GoLive (${latest.tag}).`,
        buttonText: "Atualizar",
        callback: ({ dismiss }) => {
            download();
            void dismiss();
        },
    });
}

async function checkNow(): Promise<void> {
    const helper = getHelper();
    if (!helper) return;
    const res = await helper.releasesFetch().catch(e => ({ ok: false, error: String(e) }) as ReleaseCheck);
    if (!res.ok) {
        console.warn("[FRD GoLive] verificação de atualização falhou:", res.error);
        return;
    }
    const newer = res.releases
        .filter(r => compareVersions(r.tag, FRD_VERSION) > 0)
        .sort((a, b) => compareVersions(b.tag, a.tag));
    if (!newer.length || newer[0].tag === shownTag) return;
    shownTag = newer[0].tag;
    console.info(`[FRD GoLive] atualização disponível: ${newer[0].tag} (instalada: ${FRD_VERSION})`);
    showUpdate(newer);
}

export function startUpdateCheck(): void {
    if (firstTimer || everyTimer) return;
    firstTimer = setTimeout(() => {
        firstTimer = null;
        void checkNow();
    }, FIRST_CHECK_MS);
    everyTimer = setInterval(() => void checkNow(), CHECK_EVERY_MS);
}

export function stopUpdateCheck(): void {
    if (firstTimer) clearTimeout(firstTimer);
    if (everyTimer) clearInterval(everyTimer);
    firstTimer = everyTimer = null;
}
