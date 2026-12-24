/**
 * Outbound WebSocket client: connects to the tally-e2e orchestrator bridge
 * and dispatches window.__NELA_E2E__ methods.
 */

import { isNelaE2E, nelaE2EBridgeUrl } from "./nelaE2eFlags";
import { installNelaE2EApi, type NelaE2EApi } from "./nelaE2eApi";

type BridgeRequest = {
  id: string;
  method: string;
  params?: Record<string, unknown>;
};

function snakeToCamel(method: string): string {
  return method.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

async function dispatch(
  api: NelaE2EApi,
  method: string,
  params: Record<string, unknown> = {}
): Promise<unknown> {
  const key = snakeToCamel(method) as keyof NelaE2EApi;
  const fn = api[key];
  if (typeof fn !== "function") {
    throw new Error(`Unknown E2E method: ${method}`);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return await (fn as any).call(api, params);
}

export function startNelaE2EBridge(): void {
  if (!isNelaE2E()) return;
  const api = installNelaE2EApi();
  // Prefer NELA Cloud for E2E (never private/local routing).
  void api.ensureCloud().catch((e) => {
    console.warn("[NELA_E2E] ensureCloud failed", e);
  });
  const url = nelaE2EBridgeUrl();
  let ws: WebSocket | null = null;
  let closed = false;
  let attempt = 0;

  const connect = () => {
    if (closed) return;
    attempt += 1;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      console.warn("[NELA_E2E] bridge connect failed", e);
      scheduleReconnect();
      return;
    }
    ws.onopen = () => {
      console.info("[NELA_E2E] bridge connected", url);
      attempt = 0;
    };
    ws.onmessage = (ev) => {
      void (async () => {
        let req: BridgeRequest;
        try {
          req = JSON.parse(String(ev.data)) as BridgeRequest;
        } catch {
          return;
        }
        if (!req?.id || !req.method) return;
        try {
          const result = await dispatch(api, req.method, req.params || {});
          ws?.send(JSON.stringify({ id: req.id, ok: true, result }));
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          ws?.send(JSON.stringify({ id: req.id, ok: false, error: message }));
        }
      })();
    };
    ws.onclose = () => {
      ws = null;
      scheduleReconnect();
    };
    ws.onerror = () => {
      /* onclose will reconnect */
    };
  };

  const scheduleReconnect = () => {
    if (closed) return;
    const delay = Math.min(15_000, 500 * Math.pow(1.6, Math.min(attempt, 10)));
    window.setTimeout(connect, delay);
  };

  connect();

  window.addEventListener("beforeunload", () => {
    closed = true;
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
  });
}
