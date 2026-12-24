/**
 * window.__NELA_E2E__ surface used by the orchestrator bridge / Playwright.
 */

import { Api } from "../../api";
import { handleSend } from "../sessionSendActions";
import {
  createNewWorkspace,
  switchWorkspaceById,
} from "../workspaceBridge";
import { useSessionStore } from "../../stores/sessionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useUIStore } from "../../stores/uiStore";
import { useChatModeStore } from "../../stores/chatModeStore";
import { useArtifactStreamStore } from "../../stores/artifactStreamStore";
import {
  grantTallySessionTrust,
  isTallySessionTrusted,
} from "../../stores/tallyAccessConfirmStore";
import {
  e2eResetToolLog,
  e2eToolEvents,
  e2eToolNames,
  type E2EToolEvent,
} from "./nelaE2eToolLog";

export type NelaE2EApi = {
  ping: () => Promise<{ ok: true; e2e: true }>;
  grantTrust: () => Promise<{ trusted: boolean }>;
  ensureCloud: () => Promise<{ preferredMode: string }>;
  setIntelligenceMode: (args: {
    mode: "fast" | "smart" | "deep" | "auto";
  }) => Promise<{ mode: string }>;
  connectTally: (args: {
    host: string;
    port: number;
    company?: string | null;
  }) => Promise<unknown>;
  tallyStatus: () => Promise<unknown>;
  resetToolLog: () => Promise<{ ok: true }>;
  getToolNames: () => Promise<string[]>;
  getToolEvents: () => Promise<E2EToolEvent[]>;
  sendChat: (args: { text: string }) => Promise<{
    answer: string;
    tools: string[];
    tool_events: E2EToolEvent[];
    tool_results: string[];
    artifacts: Array<{ path?: string; kind?: string }>;
    loading: boolean;
  }>;
  getLastAnswer: () => Promise<{
    answer: string;
    tools: string[];
    tool_events: E2EToolEvent[];
    artifacts: Array<{ path?: string; kind?: string }>;
  }>;
};

async function forceCloudMode(): Promise<string> {
  const { useCloudStore } = await import("../../stores/cloudStore");
  const store = useCloudStore.getState();
  if (store.preferredMode !== "cloud") {
    store.setPreferredMode("cloud");
  }
  try {
    localStorage.setItem("nela.cloud.preferredMode", "cloud");
  } catch {
    /* ignore */
  }
  return useCloudStore.getState().preferredMode;
}

function activeSession() {
  const st = useSessionStore.getState();
  return st.sessions.find((s) => s.id === st.activeSessionId) ?? null;
}

/**
 * Tear down any open ArtifactSidePanel / live dashboard iframe before starting
 * the next E2E case so background iframe polling never contends with Tally tools.
 */
async function closeOpenArtifactsAndDrain(): Promise<void> {
  let hadLiveArtifact = false;

  const streamState = useArtifactStreamStore.getState();
  if (streamState.active || streamState.html || streamState.csv) {
    hadLiveArtifact = true;
    streamState.clear();
  }

  const sessionStore = useSessionStore.getState();
  for (const s of sessionStore.sessions) {
    if (s.artifactPanelOpen || s.artifactStreamActive || s.streamingArtifactHtml) {
      hadLiveArtifact = true;
      sessionStore.updateSession(s.id, {
        artifactPanelOpen: false,
        artifactStreamActive: false,
        streamingArtifactHtml: "",
        streamingArtifactCsv: "",
      });
    }
  }

  if (typeof document !== "undefined") {
    const iframes = Array.from(document.querySelectorAll("iframe"));
    for (const frame of iframes) {
      hadLiveArtifact = true;
      try {
        frame.removeAttribute("srcdoc");
        frame.src = "about:blank";
      } catch {
        /* ignore */
      }
    }
  }

  if (hadLiveArtifact) {
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function ensureReadyForChat(): Promise<void> {
  useUIStore.getState().setSuppressStartupModal(true);

  // Tear down any previous case's open live dashboard / artifact panel first.
  await closeOpenArtifactsAndDrain();

  // Wait briefly if initial workspace list is still hydrating.
  const wsDeadline = Date.now() + 10_000;
  while (useWorkspaceStore.getState().workspaceBusy && Date.now() < wsDeadline) {
    await new Promise((r) => setTimeout(r, 150));
  }

  let wsState = useWorkspaceStore.getState();
  if (!wsState.activeWorkspace) {
    const candidate =
      wsState.startupContinueWorkspace ?? wsState.workspaces[0] ?? null;
    if (candidate) {
      await switchWorkspaceById(candidate.id);
    } else {
      await createNewWorkspace();
    }
    wsState = useWorkspaceStore.getState();
  }

  const modeStore = useChatModeStore.getState();
  if (modeStore.chatMode !== "text") {
    modeStore.setChatMode("text");
  }

  // Always start a clean session per E2E question so tool logs / artifacts don't bleed across cases.
  const sessionStore = useSessionStore.getState();
  if (wsState.activeWorkspace) {
    sessionStore.addNewSession(true);
  } else if (!activeSession()) {
    const first = sessionStore.sessions[0];
    if (first) {
      sessionStore.setActiveSessionId(first.id);
    }
  }
}

function lastAssistantContent(): string {
  const session = activeSession();
  if (!session) return "";
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const m = session.messages[i];
    if (m?.role === "assistant" && (m.content || m.artifactPath)) {
      return m.content || "";
    }
  }
  return session.streamingContent || "";
}

function lastArtifacts(): Array<{ path?: string; kind?: string }> {
  const session = activeSession();
  if (!session) return [];
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const m = session.messages[i];
    if (m?.role !== "assistant") continue;
    const out: Array<{ path?: string; kind?: string }> = [];
    if (m.artifactPath) {
      out.push({ path: m.artifactPath, kind: m.artifacts?.[0]?.kind });
    }
    for (const a of m.artifacts || []) {
      if (a.path && a.path !== m.artifactPath) {
        out.push({ path: a.path, kind: a.kind });
      }
    }
    return out;
  }
  return [];
}

async function waitUntilIdle(
  prevMessageCount: number,
  timeoutMs: number
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const session = activeSession();
    if (
      session &&
      !session.loading &&
      session.messages.length > prevMessageCount
    ) {
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Chat still loading after ${timeoutMs}ms`);
}

export function createNelaE2EApi(): NelaE2EApi {
  return {
    async ping() {
      return { ok: true as const, e2e: true as const };
    },
    async grantTrust() {
      grantTallySessionTrust();
      return { trusted: isTallySessionTrusted() };
    },
    async ensureCloud() {
      const preferredMode = await forceCloudMode();
      return { preferredMode };
    },
    async setIntelligenceMode(args) {
      const mode = args.mode;
      if (mode !== "fast" && mode !== "smart" && mode !== "deep" && mode !== "auto") {
        throw new Error(`Invalid intelligence mode: ${mode}`);
      }
      const { useModelStore } = await import("../../stores/modelStore");
      useModelStore.getState().setIntelligenceMode(mode);
      try {
        localStorage.setItem("nela:ux:intelligence-mode:v1", mode);
      } catch {
        /* ignore */
      }
      return { mode: useModelStore.getState().intelligenceMode };
    },
    async connectTally(args) {
      await forceCloudMode();
      grantTallySessionTrust();
      return Api.tallyConnect({
        host: args.host,
        port: args.port,
        company: args.company ?? null,
      });
    },
    async tallyStatus() {
      return Api.tallyStatus();
    },
    async resetToolLog() {
      e2eResetToolLog();
      return { ok: true as const };
    },
    async getToolNames() {
      return e2eToolNames();
    },
    async getToolEvents() {
      return e2eToolEvents();
    },
    async sendChat(args) {
      await forceCloudMode();
      grantTallySessionTrust();
      await ensureReadyForChat();
      e2eResetToolLog();
      const text = String(args.text || "").trim();
      if (!text) throw new Error("sendChat requires text");
      const prevCount = activeSession()?.messages.length ?? 0;
      await handleSend(text);
      await waitUntilIdle(prevCount, 240_000);
      const events = e2eToolEvents();
      return {
        answer: lastAssistantContent(),
        tools: e2eToolNames(),
        tool_events: events,
        tool_results: events
          .map((e) => e.resultPreview)
          .filter((x): x is string => Boolean(x)),
        artifacts: lastArtifacts(),
        loading: Boolean(activeSession()?.loading),
      };
    },
    async getLastAnswer() {
      return {
        answer: lastAssistantContent(),
        tools: e2eToolNames(),
        tool_events: e2eToolEvents(),
        artifacts: lastArtifacts(),
      };
    },
  };
}

declare global {
  interface Window {
    __NELA_E2E__?: NelaE2EApi;
  }
}

export function installNelaE2EApi(): NelaE2EApi {
  const api = createNelaE2EApi();
  window.__NELA_E2E__ = api;
  return api;
}
