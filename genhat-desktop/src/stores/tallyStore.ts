import { create } from "zustand";
import { Api } from "../api";
import { friendlyErrorFromUnknown } from "../app/friendlyError";
import { requireTallyConnectorAccess } from "../app/tallyAccess";

type TallyStatus = {
  connected: boolean;
  host?: string | null;
  port?: number | null;
  company?: string | null;
  lastError?: string | null;
  needsRestart?: boolean;
};

type TallyScanResult = {
  ok: boolean;
  host: string;
  ports: number[];
  scanned: number;
  error?: string | null;
};

const BOOKS_ONLY_KEY = "nela:tally:books-only:v1";
const COMPANY_WATCH_MS = 5000;
let companySyncing = false;

function readBooksOnly(): boolean {
  try {
    return localStorage.getItem(BOOKS_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

type TallyStore = {
  connected: boolean;
  host: string;
  port: number;
  company: string;
  /** When true and Tally is connected, chat may use only Tally data. */
  booksOnly: boolean;
  loading: boolean;
  scanning: boolean;
  error: string | null;
  /** Tally is open, but XML stays off until it is restarted. */
  needsRestart: boolean;
  wizardOpen: boolean;
  /** Shown after a live connection drops because Tally closed. */
  reconnectPrompt: boolean;
  /** True while the health ping should keep running. */
  watching: boolean;
  setBooksOnly: (enabled: boolean) => void;
  openWizard: () => void;
  closeWizard: () => void;
  refresh: () => Promise<void>;
  scanPorts: (host?: string) => Promise<TallyScanResult | null>;
  connect: (input: {
    host: string;
    port: number;
    company?: string;
  }) => Promise<boolean>;
  restart: (input: {
    host: string;
    port: number;
    company?: string;
  }) => Promise<boolean>;
  disconnect: () => Promise<void>;
  /** Ask Tally which company is open and update the saved name. */
  syncCompany: () => Promise<void>;
  /** Start Tally again through the connector after it closed. */
  reconnect: () => Promise<boolean>;
  dismissReconnect: () => void;
};

/** True when Tally is connected and the user locked chat to books-only data. */
export function isTallyBooksOnlyActive(): boolean {
  const state = useTallyStore.getState();
  return state.connected && state.booksOnly;
}

export const useTallyStore = create<TallyStore>((set, get) => ({
  connected: false,
  host: "127.0.0.1",
  port: 9000,
  company: "",
  booksOnly: readBooksOnly(),
  loading: false,
  scanning: false,
  error: null,
  needsRestart: false,
  wizardOpen: false,
  reconnectPrompt: false,
  watching: false,

  setBooksOnly: (enabled) => {
    try {
      localStorage.setItem(BOOKS_ONLY_KEY, enabled ? "1" : "0");
    } catch {
      /* ignore */
    }
    set({ booksOnly: enabled });
  },

  openWizard: () => {
    if (!requireTallyConnectorAccess()) return;
    set({ wizardOpen: true, error: null, needsRestart: false });
  },
  closeWizard: () => set({ wizardOpen: false }),

  scanPorts: async (host) => {
    set({ scanning: true, error: null });
    try {
      const result = (await Api.tallyScanPorts({
        host: host?.trim() || get().host || "127.0.0.1",
      })) as TallyScanResult;
      if (result.ok && result.ports.length > 0) {
        set({
          scanning: false,
          host: result.host || get().host,
          port: result.ports[0],
          error: null,
        });
      } else {
        set({
          scanning: false,
          error:
            result.error?.trim() ||
            `No Tally HTTP server found on ${result.scanned} common ports. Enter the port from TallyPrime settings.`,
        });
      }
      return result;
    } catch (e) {
      set({ scanning: false, error: friendlyErrorFromUnknown(e) });
      return null;
    }
  },

  refresh: async () => {
    try {
      const status = (await Api.tallyStatus()) as TallyStatus;
      set({
        connected: Boolean(status.connected),
        host: status.host?.trim() || get().host || "127.0.0.1",
        port: status.port ?? get().port ?? 9000,
        company: status.company ?? "",
        error: status.lastError ?? null,
        watching: status.connected ? true : get().watching,
      });
      if (status.connected || get().watching) void get().syncCompany();
    } catch (e) {
      set({ connected: false, error: friendlyErrorFromUnknown(e) });
    }
  },

  connect: async (input) => {
    if (!requireTallyConnectorAccess()) {
      set({ loading: false });
      return false;
    }
    set({ loading: true, error: null });
    try {
      const status = (await Api.tallyConnect({
        host: input.host.trim() || "127.0.0.1",
        port: input.port || 9000,
        company: input.company?.trim() || null,
      })) as TallyStatus;
      set({
        connected: Boolean(status.connected),
        host: status.host ?? input.host,
        port: status.port ?? input.port,
        company: status.company ?? input.company ?? "",
        loading: false,
        error: status.lastError ?? null,
        needsRestart: Boolean(status.needsRestart) && !status.connected,
        wizardOpen: status.connected ? false : get().wizardOpen,
        watching: status.connected ? true : get().watching,
      });
      return Boolean(status.connected);
    } catch (e) {
      set({ loading: false, error: friendlyErrorFromUnknown(e), needsRestart: false });
      return false;
    }
  },

  restart: async (input) => {
    if (!requireTallyConnectorAccess()) {
      set({ loading: false });
      return false;
    }
    set({ loading: true, error: null, needsRestart: false });
    try {
      const status = (await Api.tallyRestart({
        host: input.host.trim() || "127.0.0.1",
        port: input.port || 9000,
        company: input.company?.trim() || null,
      })) as TallyStatus;
      set({
        connected: Boolean(status.connected),
        host: status.host ?? input.host,
        port: status.port ?? input.port,
        company: status.company ?? input.company ?? "",
        loading: false,
        error: status.lastError ?? null,
        needsRestart: Boolean(status.needsRestart) && !status.connected,
        wizardOpen: status.connected ? false : get().wizardOpen,
        watching: status.connected ? true : get().watching,
      });
      return Boolean(status.connected);
    } catch (e) {
      set({ loading: false, error: friendlyErrorFromUnknown(e) });
      return false;
    }
  },

  disconnect: async () => {
    set({ loading: true, error: null });
    try {
      await Api.tallyDisconnect();
      const { clearTallySessionTrust } = await import(
        "./tallyAccessConfirmStore"
      );
      clearTallySessionTrust();
      set({ connected: false, loading: false, watching: false, reconnectPrompt: false, error: null });
    } catch (e) {
      set({ loading: false, error: friendlyErrorFromUnknown(e) });
    }
  },

  syncCompany: async () => {
    if (companySyncing || get().loading) return;
    if (!get().connected && !get().watching) return;
    companySyncing = true;
    try {
      const status = (await Api.tallyPing()) as TallyStatus;
      if (!get().watching) return;
      const wasConnected = get().connected;
      const nextConnected = Boolean(status.connected);
      const savedCompany = typeof get().company === "string" ? get().company : "";
      const next =
        (typeof status.company === "string" ? status.company.trim() : "") || savedCompany;
      const companyChanged = Boolean(next) && next !== savedCompany;
      const port =
        typeof status.port === "number" && Number.isFinite(status.port)
          ? status.port
          : get().port;
      const dropped = wasConnected && !nextConnected;
      set({
        company: next,
        host: status.host?.trim() || get().host,
        port,
        connected: nextConnected,
        watching: dropped ? false : get().watching,
        reconnectPrompt: dropped ? true : nextConnected ? false : get().reconnectPrompt,
        error: nextConnected || dropped
          ? null
          : (status.lastError ?? "Tally is closed or not responding."),
      });
      if (wasConnected !== nextConnected || (nextConnected && companyChanged)) {
        const { useConnectorStore } = await import("./connectorStore");
        void useConnectorStore.getState().refresh();
      }
    } catch {
      /* A single failed call keeps the last status until the next ping. */
    } finally {
      companySyncing = false;
    }
  },

  reconnect: async () => {
    const { host, port, company } = get();
    const input = {
      host: host.trim() || "127.0.0.1",
      port: port || 9000,
      company: (typeof company === "string" ? company.trim() : "") || undefined,
    };
    let ok = await get().connect(input);
    if (!ok && get().needsRestart) {
      ok = await get().restart(input);
    }
    if (ok) {
      set({ reconnectPrompt: false, error: null });
      const { useConnectorStore } = await import("./connectorStore");
      await useConnectorStore.getState().refresh();
    }
    return ok;
  },

  dismissReconnect: () => {
    set({ reconnectPrompt: false, watching: false });
  },
}));

if (typeof window !== "undefined") {
  window.setInterval(() => {
    const state = useTallyStore.getState();
    if (state.loading || (!state.connected && !state.watching)) return;
    void state.syncCompany();
  }, COMPANY_WATCH_MS);
}
