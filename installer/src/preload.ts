import { contextBridge, ipcRenderer } from "electron";

import type { UpdateState } from "./lib/updater";

interface Probe {
    ok: boolean;
    latencyMs?: number;
    version?: string;
    transport?: string;
    authMode?: string;
    oauth?: boolean;
    error?: string;
}
type ApplyResult =
    | { ok: true; domain: string; transport: string; }
    | { ok: false; reason: "mac-full-disk" | "no-discord" | "failed"; message: string; detail: string; };
interface Group { guildId: string; guildName: string; icon?: string; }

contextBridge.exposeInMainWorld("installer", {
    defaults: () => ipcRenderer.invoke("defaults") as Promise<{ host: string; version: string; logUpload: boolean; }>,
    probe: (host: string) => ipcRenderer.invoke("probe", host) as Promise<Probe>,
    groups: (host: string) => ipcRenderer.invoke("groups", host) as Promise<Group[]>,
    apply: (host: string, logUpload: boolean) => ipcRenderer.invoke("apply", host, logUpload) as Promise<ApplyResult>,
    openFullDiskSettings: () => ipcRenderer.invoke("open-full-disk-settings"),
    relaunchAndApply: () => ipcRenderer.invoke("relaunch-and-apply"),
    openHub: (host: string) => ipcRenderer.invoke("open-hub", host),
    updateState: () => ipcRenderer.invoke("update-state") as Promise<UpdateState>,
    onUpdate: (cb: (s: UpdateState) => void) => {
        ipcRenderer.on("update-status", (_e, s: UpdateState) => cb(s));
    },
    openRelease: () => ipcRenderer.invoke("open-release"),
    /** O Discord pediu (frdgolive://update) para reaplicar a modificação. */
    onAutoApply: (cb: () => void) => {
        ipcRenderer.on("auto-apply", () => cb());
    },
});
