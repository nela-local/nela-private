/** Ring buffer of structured tool outcomes observed during E2E chat turns. */

export type E2EToolEvent = {
  name: string;
  at: number;
  ok: boolean;
  rowCount: number | null;
  artifactPath: string | null;
  error: string | null;
  resultPreview?: string;
};

const MAX = 64;
const MAX_PREVIEW_CHARS = 8000;
let events: E2EToolEvent[] = [];

function parseStructuredOutcome(raw?: string): {
  ok: boolean;
  rowCount: number | null;
  artifactPath: string | null;
  error: string | null;
} {
  if (!raw) {
    return { ok: true, rowCount: null, artifactPath: null, error: null };
  }
  const trimmed = raw.trim();
  if (
    trimmed.startsWith("Unknown tool:") ||
    /^[a-z0-9_]+\s+failed:/i.test(trimmed) ||
    trimmed.startsWith("run_xlsx_python requires ")
  ) {
    return {
      ok: false,
      rowCount: null,
      artifactPath: null,
      error: trimmed.slice(0, 500),
    };
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        // Explicit `ok: false` or non-empty `error`/`reason` without `ok: true` marks failure.
        let ok = true;
        if (typeof parsed.ok === "boolean") {
          ok = parsed.ok;
        } else if (
          (typeof parsed.error === "string" && parsed.error.trim().length > 0) ||
          (typeof parsed.reason === "string" && parsed.reason.trim().length > 0)
        ) {
          ok = false;
        }

        // Note: tally_status returns { connected: boolean, lastError?: string } without `ok`.
        if (
          typeof parsed.connected === "boolean" &&
          parsed.ok === undefined
        ) {
          ok = true;
        }

        let rowCount: number | null = null;
        if (typeof parsed.rowCount === "number") {
          rowCount = parsed.rowCount;
        } else if (Array.isArray(parsed.ledgers)) {
          rowCount = parsed.ledgers.length;
        } else if (Array.isArray(parsed.rows)) {
          rowCount = parsed.rows.length;
        } else if (Array.isArray(parsed.lines)) {
          rowCount = parsed.lines.length;
        } else if (Array.isArray(parsed.bills)) {
          rowCount = parsed.bills.length;
        } else if (
          parsed.receivables &&
          typeof parsed.receivables === "object" &&
          Array.isArray((parsed.receivables as { ledgers?: unknown[] }).ledgers)
        ) {
          const rCount = (parsed.receivables as { ledgers: unknown[] }).ledgers
            .length;
          const pCount =
            parsed.payables &&
            typeof parsed.payables === "object" &&
            Array.isArray((parsed.payables as { ledgers?: unknown[] }).ledgers)
              ? (parsed.payables as { ledgers: unknown[] }).ledgers.length
              : 0;
          rowCount = rCount + pCount;
        }

        const artifactPath =
          typeof parsed.path === "string" && parsed.path.trim()
            ? parsed.path.trim()
            : null;
        const errStr =
          typeof parsed.error === "string" && parsed.error.trim()
            ? parsed.error.trim()
            : typeof parsed.reason === "string" && parsed.reason.trim()
              ? parsed.reason.trim()
              : null;

        return {
          ok,
          rowCount,
          artifactPath,
          error: ok ? null : errStr,
        };
      }
    } catch {
      /* non-JSON tool text */
    }
  }

  return { ok: true, rowCount: null, artifactPath: null, error: null };
}

export function e2eRecordTool(name: string, rawResult?: string): void {
  const outcome = parseStructuredOutcome(rawResult);
  events.push({
    name,
    at: Date.now(),
    ok: outcome.ok,
    rowCount: outcome.rowCount,
    artifactPath: outcome.artifactPath,
    error: outcome.error,
    resultPreview: rawResult?.slice(0, MAX_PREVIEW_CHARS),
  });
  if (events.length > MAX) events = events.slice(-MAX);
}

export function e2eResetToolLog(): void {
  events = [];
}

export function e2eToolNames(): string[] {
  return events.map((e) => e.name);
}

export function e2eToolEvents(): E2EToolEvent[] {
  return [...events];
}
