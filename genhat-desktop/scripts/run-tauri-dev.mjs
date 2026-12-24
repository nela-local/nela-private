#!/usr/bin/env node
/**
 * Launch `tauri dev` inside an isolated user systemd scope on Linux (when
 * `systemd-run` is available) so Cargo/WebKit2GTK memory bursts can never
 * cause `systemd-oomd` to terminate the parent IDE (Cursor / VS Code).
 * Falls back transparently to direct `npx tauri dev` on Windows/macOS or
 * systems without systemd user sessions.
 */

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const extraArgs = process.argv.slice(2);
const isWindows = process.platform === "win32";
const isLinux = process.platform === "linux";

function canUseSystemdScope() {
  if (!isLinux || process.env.NELA_NO_SYSTEMD_SCOPE === "1") return false;
  const probe = spawnSync("systemd-run", ["--user", "--scope", "true"], {
    stdio: "ignore",
  });
  return probe.status === 0;
}

const tauriBin = path.join(
  root,
  "node_modules",
  ".bin",
  isWindows ? "tauri.cmd" : "tauri",
);

const useScope = canUseSystemdScope();
const cmd = useScope ? "systemd-run" : tauriBin;
const args = useScope
  ? [
      "--user",
      "--scope",
      "-p",
      "MemoryHigh=6G",
      tauriBin,
      "dev",
      ...extraArgs,
    ]
  : ["dev", ...extraArgs];

const env = { ...process.env };
if (isLinux) {
  // WebKitGTK 2.52 otherwise presents a blank white window on this Intel + X11 setup.
  // Do not set WEBKIT_DISABLE_DMABUF_RENDERER: on 2.52 that aborts EGL init.
  if (!env.WEBKIT_DMABUF_RENDERER_FORCE_SHM) env.WEBKIT_DMABUF_RENDERER_FORCE_SHM = "1";
}

const child = spawn(cmd, args, {
  cwd: root,
  stdio: "inherit",
  env,
  shell: isWindows,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 0);
  }
});
