/**
 * Dev-only E2E flags. Enabled when Vite was started with VITE_NELA_E2E=1
 * (orchestrator sets this for `npm run tauri:dev`).
 */

export function isNelaE2E(): boolean {
  try {
    if (String(import.meta.env.VITE_NELA_E2E || "") === "1") return true;
    // Allow a live driver session without rebuilding Vite env (dev only).
    if (import.meta.env.DEV && typeof localStorage !== "undefined") {
      return localStorage.getItem("nela:e2e:driver") === "1";
    }
    return false;
  } catch {
    return false;
  }
}

function ensureAppRoleParam(rawUrl: string): string {
  if (/[?&]role=/i.test(rawUrl)) return rawUrl;
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}role=app`;
}

export function nelaE2EBridgeUrl(): string {
  try {
    const raw = String(import.meta.env.VITE_NELA_E2E_BRIDGE_URL || "").trim();
    if (raw) return ensureAppRoleParam(raw);
  } catch {
    /* ignore */
  }
  return "ws://127.0.0.1:17321?role=app";
}
