import { join, resolve } from "node:path";
import { app, BrowserWindow, ipcMain, Menu, nativeTheme, shell } from "electron";

import { fetchConfig, readLogUpload, writeVencordConfig } from "./lib/config.js";
import { downloadInstallerCli, ensureBundledDist, InjectError, runInject } from "./lib/inject.js";
import { userDataDir } from "./lib/paths.js";
import { cachedIconDataUrl, hasAutoApply, loadPrefs, rememberHost, requestAutoApply, takeAutoApply } from "./lib/store.js";
import { checkForUpdatesNow, currentUpdateState, initUpdater, onUpdateState, openReleasePage, setBusy } from "./lib/updater.js";

// ── frdgolive:// ────────────────────────────────────────────────────────────────
// O plugin no Discord abre frdgolive://update quando sai uma versão nova: o app se
// atualiza (electron-updater) e, já na versão nova, reaplica a modificação sozinho.
const PROTOCOL = "frdgolive";

let mainWindow: BrowserWindow | null = null;
let loaded = false;

if (process.defaultApp) {
    // `electron .` em desenvolvimento: o SO precisa chamar o electron com o caminho do app.
    if (process.argv[1]) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [resolve(process.argv[1])]);
} else {
    app.setAsDefaultProtocolClient(PROTOCOL);
}

function findDeepLink(argv: string[]): string | undefined {
    return argv.find(a => a.toLowerCase().startsWith(PROTOCOL + "://"));
}

function handleDeepLink(url: string): void {
    let action = "";
    try { action = (new URL(url).hostname || new URL(url).pathname.replace(/^\/+/, "")).toLowerCase(); }
    catch { return; }
    if (action !== "update") return;
    requestAutoApply();
    if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    } else if (app.isReady()) {
        createWindow(); // macOS: app aberto sem janela — o check ao carregar segue o pedido
        return;
    }
    // Abertura a frio: o initUpdater checa ao carregar a janela e o pedido já está salvo.
    if (loaded) checkForUpdatesNow();
}

// Uma instância só: a segunda (aberta pelo link no Windows/Linux) passa o link para esta.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    app.on("second-instance", (_e, argv) => {
        const link = findDeepLink(argv);
        if (link) handleDeepLink(link);
        else if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
    });
    // macOS: o link chega por evento (também antes do ready, na abertura a frio).
    app.on("open-url", (event, url) => {
        event.preventDefault();
        handleDeepLink(url);
    });
    const coldLink = findDeepLink(process.argv);
    if (coldLink) handleDeepLink(coldLink);
}

onUpdateState(s => {
    if (!hasAutoApply()) return;
    switch (s.state) {
        case "none":
        case "disabled":
        case "error":
            // Já na última versão (ou sem como checar): reaplica o que este app traz.
            if (takeAutoApply()) mainWindow?.webContents.send("auto-apply");
            break;
        case "manual":
            // macOS sem Developer ID: não instala sozinho. Abre o download; o pedido fica salvo
            // e a versão nova, ao abrir, reaplica a modificação.
            openReleasePage();
            break;
        default:
            // baixando/instalando: o app reinicia na versão nova e reaplica de lá.
            break;
    }
});

function normalizeHost(host: string): string {
    let h = (host || "").trim().replace(/\/+$/, "");
    if (h && !/^https?:\/\//i.test(h)) h = "https://" + h;
    return h;
}

function createWindow(): void {
    const win = new BrowserWindow({
        width: 940,
        height: 680,
        resizable: false,
        title: "FRD GoLive",
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#0b0d13" : "#f2f4f8",
        ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : {}),
        webPreferences: { preload: join(__dirname, "preload.js") },
    });
    mainWindow = win;
    win.on("closed", () => { if (mainWindow === win) { mainWindow = null; loaded = false; } });
    win.webContents.on("did-finish-load", () => { loaded = true; });
    // Sem menu em nenhum sistema (Menu.setApplicationMenu(null) no whenReady). No macOS,
    // sem o menu "Editar" os atalhos de edição e de janela param: tratamos aqui.
    if (process.platform === "darwin") {
        win.webContents.on("before-input-event", (event, input) => {
            if (input.type !== "keyDown" || !input.meta || input.control || input.alt) return;
            const wc = win.webContents;
            const key = input.key.toLowerCase();
            const actions: Record<string, () => void> = {
                c: () => wc.copy(),
                v: () => wc.paste(),
                x: () => wc.cut(),
                a: () => wc.selectAll(),
                z: () => (input.shift ? wc.redo() : wc.undo()),
                q: () => app.quit(),
                w: () => win.close(),
                h: () => app.hide(),
                m: () => win.minimize(),
            };
            const run = actions[key];
            if (run) { event.preventDefault(); run(); }
        });
    }
    initUpdater(win);
    void win.loadFile(join(__dirname, "..", "renderer", "index.html"));
}

app.whenReady().then(() => {
    if (!gotLock) return;
    // Sem a barra "File Edit View Window Help" (Windows/Linux) nem os menus do macOS.
    Menu.setApplicationMenu(null);
    createWindow();
    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("defaults", () => ({ host: loadPrefs().host ?? "", version: app.getVersion(), logUpload: readLogUpload(userDataDir()) }));
ipcMain.handle("update-state", () => currentUpdateState());
ipcMain.handle("open-release", () => openReleasePage());

interface Probe {
    ok: boolean;
    latencyMs?: number;
    version?: string;
    transport?: string;
    authMode?: string;
    oauth?: boolean;
    error?: string;
}

ipcMain.handle("probe", async (_e, host: string): Promise<Probe> => {
    const base = normalizeHost(host);
    if (!base) return { ok: false, error: "empty" };
    const started = Date.now();
    try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 6000);
        const [healthRes, configRes] = await Promise.all([
            fetch(base + "/health", { signal: ctrl.signal, cache: "no-store" }),
            fetch(base + "/config", { signal: ctrl.signal, cache: "no-store" }),
        ]);
        clearTimeout(t);
        if (!healthRes.ok) throw new Error("HTTP " + healthRes.status);
        const h = await healthRes.json() as { version?: string; transport?: string; };
        const cfg = configRes.ok ? await configRes.json() as { authMode?: string; oauth?: boolean; } : {};
        rememberHost(base);
        return { ok: true, latencyMs: Date.now() - started, version: h.version, transport: h.transport, authMode: cfg.authMode, oauth: cfg.oauth };
    } catch (e) {
        return { ok: false, error: (e as Error).name === "AbortError" ? "timeout" : (e as Error).message };
    }
});

ipcMain.handle("groups", async (_e, host: string) => {
    const base = normalizeHost(host);
    if (!base) return [];
    try {
        const res = await fetch(base + "/groups", { cache: "no-store" });
        if (!res.ok) return [];
        const list = await res.json() as { guildId: string; guildName: string; icon?: string; }[];
        return Promise.all(list.map(async g => ({
            guildId: g.guildId,
            guildName: g.guildName,
            icon: g.icon ? await cachedIconDataUrl(g.icon) : undefined,
        })));
    } catch {
        return [];
    }
});

ipcMain.handle("apply", async (_e, host: string, logUpload: boolean) => {
    setBusy(true);
    try {
        const { base, config } = await fetchConfig(host);
        rememberHost(base);
        ensureBundledDist();
        const domain = writeVencordConfig(userDataDir(), base, config, logUpload !== false);
        const cli = await downloadInstallerCli();
        try {
            await runInject(cli);
        } catch (e) {
            // Motivo conhecido: devolve estruturado (um throw no IPC vira só texto).
            if (e instanceof InjectError) return { ok: false, reason: e.reason, message: e.message, detail: e.detail };
            throw e;
        }
        return { ok: true, domain, transport: config.transport };
    } finally {
        setBusy(false);
    }
});

// Ajustes do Sistema → Privacidade e Segurança → Acesso Total ao Disco.
ipcMain.handle("open-full-disk-settings", () => {
    if (process.platform === "darwin") return shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles");
});

// O macOS só aplica o Acesso Total ao Disco num processo novo: reabre e reaplica sozinho.
ipcMain.handle("relaunch-and-apply", () => {
    requestAutoApply();
    app.relaunch();
    app.exit(0);
});

ipcMain.handle("open-hub", (_e, host: string) => {
    const base = normalizeHost(host);
    if (base) return shell.openExternal(base);
});
