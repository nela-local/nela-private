import { defineConfig } from "@playwright/test";

/**
 * Layer 2 Playwright suite.
 *
 * Default mode talks to the E2E WebSocket bridge (same path as the Python
 * orchestrator). Set NELA_E2E_PLAYWRIGHT_UI=1 and NELA_E2E_CDP_URL to also
 * exercise the chat-input DOM inside a Chromium-debuggable WebView.
 */
export default defineConfig({
  testDir: "./tests",
  timeout: 240_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["json", { outputFile: "../reports/playwright-last.json" }]],
  use: {
    trace: "on-first-retry",
  },
});
