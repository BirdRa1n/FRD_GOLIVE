import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

let logUploadListener: ((on: boolean) => void) | null = null;

export function onLogUploadChange(fn: (on: boolean) => void): void {
    logUploadListener = fn;
}

let updateCheckListener: ((on: boolean) => void) | null = null;

export function onUpdateCheckChange(fn: (on: boolean) => void): void {
    updateCheckListener = fn;
}

export const settings = definePluginSettings({
    updateCheck: {
        type: OptionType.BOOLEAN,
        description: "Avisar quando sair uma versão nova do FRD GoLive (consulta as releases do projeto no GitHub ao abrir o Discord e a cada 6 horas) e mostrar o que mudou.",
        default: true,
        onChange: (on: boolean) => updateCheckListener?.(on),
    },
    autoInstallUpdate: {
        type: OptionType.BOOLEAN,
        description: "Quando sair uma versão nova, abrir o instalador do FRD GoLive sozinho (depois de 5 segundos) para baixar a atualização e reaplicar a modificação. Desligado: só avisa e você atualiza quando quiser.",
        default: true,
    },
    logUpload: {
        type: OptionType.BOOLEAN,
        description: "Enviar os logs do Discord (console, conexão e estatísticas de mídia, sem tokens) para o servidor dos admins a cada 5 minutos. Desligar impossibilita a gente de achar eventuais erros.",
        default: true,
        onChange: (on: boolean) => logUploadListener?.(on),
    },
    nativeStreamEndpoint: {
        type: OptionType.STRING,
        description: "Private native Go Live server — e.g. stream.example.com/dstream. The installer fills this in. Both senders and viewers need it. Empty = disabled (Go Live goes to Discord).",
        default: "",
        restartNeeded: true,
    },
    nativeStreamDave: {
        type: OptionType.BOOLEAN,
        description: "Cifrar o áudio da transmissão ponta a ponta (DAVE v1 / E2EE) — o servidor não vê o conteúdo. Requer o servidor com NATIVE_STREAM_DAVE=1. Ver docs/DAVE.md.",
        default: true,
        restartNeeded: true,
    },
    excludeDiscordAudio: {
        type: OptionType.BOOLEAN,
        description: "Transmitir o som SEM o áudio do Discord (a call não vai para a live — ninguém se escuta). Windows 10 2004+. Desligue só se o som da transmissão falhar.",
        default: true,
        restartNeeded: true,
    },
    unlockNativeVideoGate: {
        type: OptionType.BOOLEAN,
        description: "Desbloquear os botões nativos de tela/câmera em regiões censuradas (necessário para o Go Live nativo poder iniciar a transmissão privada).",
        default: true,
    },
    videoGuardExperiment: {
        type: OptionType.STRING,
        description: "Nome do experimento do 'video guard' do Discord (atualize se o Discord rotacionar e os botões voltarem a ficar bloqueados)",
        default: "2026-08-video-guard",
    },

    streamProbe: {
        type: OptionType.BOOLEAN,
        description: "[Diagnóstico] Registrar o protocolo do Go Live nativo no console (FRDStreamProbe.copy() copia o log). Só leitura.",
        default: false,
        restartNeeded: true,
    },
    diagMcp: {
        type: OptionType.BOOLEAN,
        description: "[Diagnóstico] Ponte MCP: conecta o Discord a um agente local (OpenCode + mcp/) para inspeção ao vivo — stats de mídia, protocolo, stores, eval. Só em máquina própria: quem usa a ponte executa código no Discord. Ver docs/MCP-DIAG.md.",
        default: false,
        restartNeeded: true,
    },
    diagMcpUrl: {
        type: OptionType.STRING,
        description: "[Diagnóstico] URL da ponte MCP local (o servidor mcp/).",
        default: "http://127.0.0.1:8756",
        restartNeeded: true,
    },
});
