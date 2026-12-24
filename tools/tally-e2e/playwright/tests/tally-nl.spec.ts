import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const QUESTIONS = path.join(ROOT, "cases/questions.yaml");
function ensureDriverRole(rawUrl: string): string {
  if (/[?&]role=/i.test(rawUrl)) return rawUrl;
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}role=driver`;
}

const BRIDGE_URL = ensureDriverRole(
  process.env.NELA_E2E_BRIDGE_URL || "ws://127.0.0.1:17321"
);
const HOST = process.env.NELA_TALLY_E2E_HOST || "127.0.0.1";
const PORT = Number(process.env.NELA_TALLY_E2E_PORT || "9000");
const COMPANY = process.env.NELA_TALLY_E2E_COMPANY || "NELA Seed Co";

type Case = {
  id: string;
  question?: string;
  expect_tools?: string[];
  expect_artifact?: boolean;
  api_only?: boolean;
};

async function bridgeCall(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 180_000
): Promise<Record<string, unknown>> {
  const { default: WebSocket } = await import("ws");
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(BRIDGE_URL);
    const id = `pw-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(new Error(`bridge timeout for ${method}`));
    }, timeoutMs);

    ws.on("open", () => {
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (String(msg.id) !== id) return;
        clearTimeout(timer);
        ws.close();
        if (msg.ok === false) {
          reject(new Error(msg.error || `${method} failed`));
        } else {
          resolve((msg.result || {}) as Record<string, unknown>);
        }
      } catch (e) {
        clearTimeout(timer);
        reject(e);
      }
    });
    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function loadCases(): Case[] {
  const raw = YAML.parse(fs.readFileSync(QUESTIONS, "utf8")) || {};
  return (raw.cases || []) as Case[];
}

test.describe("NELA Tally NL suite (bridge)", () => {
  test.beforeAll(async () => {
    await bridgeCall("ping", {}, 30_000);
    await bridgeCall(
      "connect_tally",
      { host: HOST, port: PORT, company: COMPANY },
      60_000
    );
    await bridgeCall("grant_trust", {}, 15_000);
  });

  for (const c of loadCases()) {
    test(`case ${c.id}`, async () => {
      test.skip(Boolean(c.api_only), "API-only — covered by Layer 1");
      expect(c.question, "question required").toBeTruthy();

      await bridgeCall("reset_tool_log", {}, 15_000);
      const chat = await bridgeCall(
        "send_chat",
        { text: c.question },
        240_000
      );
      const tools = (chat.tools as string[]) || [];
      const artifacts = (chat.artifacts as unknown[]) || [];
      const answer = String(chat.answer || "");

      for (const t of c.expect_tools || []) {
        expect(tools, `expected tool ${t}; got ${JSON.stringify(tools)}`).toContain(
          t
        );
      }
      if (c.expect_artifact) {
        expect(artifacts.length, "expected artifact").toBeGreaterThan(0);
      }
      expect(answer.length + artifacts.length).toBeGreaterThan(0);
    });
  }
});

/**
 * Optional UI path: when Chromium CDP is available for the Tauri/WebView shell,
 * type into [data-testid=chat-input]. Bridge remains source of truth for tools.
 */
test.describe("NELA Tally NL suite (UI optional)", () => {
  test.skip(
    !process.env.NELA_E2E_PLAYWRIGHT_UI || !process.env.NELA_E2E_CDP_URL,
    "Set NELA_E2E_PLAYWRIGHT_UI=1 and NELA_E2E_CDP_URL"
  );

  test("types into chat-input", async ({ playwright }) => {
    const browser = await playwright.chromium.connectOverCDP(
      process.env.NELA_E2E_CDP_URL!
    );
    const context = browser.contexts()[0] || (await browser.newContext());
    const page = context.pages()[0] || (await context.newPage());
    const input = page.locator('[data-testid="chat-input"]');
    await expect(input).toBeVisible({ timeout: 60_000 });
    await input.fill("Is my Tally company connected?");
    await input.press("Enter");
    // Prefer bridge readout for assertions
    const last = await bridgeCall("get_last_answer", {}, 120_000);
    expect(String(last.answer || "").length).toBeGreaterThan(0);
  });
});
