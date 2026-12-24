# tally-e2e — NELA × Tally hybrid E2E

Repeatable workflow that:

1. Starts **TallyPrime** (Wine) and waits for HTTP on `:9000`
2. Seeds allowlisted company data via **tally-seed**
3. Runs **Layer 1** Rust connector goldens (100% of NELA’s implemented Export APIs)
4. Starts **NELA** (`tauri:dev` with `NELA_E2E=1`) and a WebSocket control bridge
5. Runs **Layer 2** NL chat questions (tool selection + numeric checks)
6. Writes an agent-ready **`report.md` / `report.json`**

Out-of-scope Tally surfaces (Import, ODBC, GST returns, Balance Sheet, …) are listed as **gaps**, not failures.

## One-time Tally setup

1. Install TallyPrime Edit Log under Wine (default path in `tally_e2e/config.yaml`).
2. Create company **`NELA Seed Co`** (allowlisted by tally-seed).
3. Enable HTTP Server: **F1 → Connectivity → Server / Both**, port **9000**.
4. Keep that company open (or loadable) when the suite runs.

## Install

```bash
cd nela/tools/tally-e2e
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

# Optional Playwright runner (same cases via bridge)
cd playwright && npm install && cd ..
```

## Run

**Prefer light mode on low-RAM machines** (skips `tauri:dev`, Playwright, cargo, seed — ~10s):

```bash
cd nela/genhat-desktop && npm run e2e:tally:light
# or:
cd nela/tools/tally-e2e && PYTHONPATH=. python3 -m tally_e2e run --light
```

Full hybrid (heavy — needs free RAM for Tauri + Cloud chat):

```bash
cd nela/genhat-desktop && npm run e2e:tally
```

Or directly:

```bash
cd nela/tools/tally-e2e
python3 -m tally_e2e preflight
python3 -m tally_e2e run --scenario msme-trading-gst --scale small
```

Layer 2 uses **NELA Cloud** (forced via `ensure_cloud` / preferredMode=`cloud`), not local models.

Useful flags:

| Flag | Meaning |
|------|---------|
| `--skip-seed` | Do not regenerate/push seed XML |
| `--skip-layer1` | Skip Rust live goldens |
| `--skip-layer2` | Skip NL chat suite |
| `--skip-nela` | Do not launch Tauri (Layer 2 needs a bridge-connected app) |
| `--keep-nela` | Leave NELA running after the run |
| `--kill-tally` | Stop the Wine Tally process we started |

Layer 1 only (Tally must already be up):

```bash
export NELA_TALLY_E2E=1
export NELA_TALLY_E2E_COMPANY="NELA Seed Co"
export NELA_TALLY_E2E_OUT=/tmp/nela-l1
cd nela/genhat-desktop/src-tauri
cargo test -p app --features live-tally-e2e --lib connectors::tally::live_e2e -- --ignored --nocapture --test-threads=1
```

Playwright (bridge must be up + NELA connected):

```bash
cd nela/tools/tally-e2e/playwright
NELA_E2E_BRIDGE_URL=ws://127.0.0.1:17321 npm test
```

Optional UI path (Chromium CDP WebView):

```bash
NELA_E2E_PLAYWRIGHT_UI=1 NELA_E2E_CDP_URL=http://127.0.0.1:9222 npm test
```

## Reports

Each run writes:

```
reports/<run-id>/
  report.md          # hand to a coding agent
  report.json
  layer1/            # Rust case dumps + cargo logs
  layer2/            # per-question JSON
  seed/              # generated Import XML + plan_summary
  logs/              # tally.log / nela.log
```

`report.md` includes coverage, expected vs actual, gap inventory, and **Suggested fixes for coding agent**.

## E2E app hooks (`NELA_E2E=1`)

When Vite is started with `VITE_NELA_E2E=1`:

- Tally connector entitlement is bypassed
- Tally Allow cards auto-confirm / session-trust
- `window.__NELA_E2E__` exposes `connectTally`, `sendChat`, tool logs, …
- App connects outbound to `ws://127.0.0.1:17321` (orchestrator bridge)

Layer 2 still needs a working Cloud (or local) tool loop so the model can emit `tally_*` tool calls.
