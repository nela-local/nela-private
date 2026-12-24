#!/usr/bin/env node
/**
 * Build and stage sidecars before `tauri dev` / `tauri build`.
 *
 * Usage:
 *   node scripts/prepare-sidecars.mjs              # incremental debug check/build
 *   node scripts/prepare-sidecars.mjs --release    # incremental release check/build
 *   node scripts/prepare-sidecars.mjs --force      # force touch + full rebuild
 *   node scripts/prepare-sidecars.mjs --with-mcp   # also build legacy standalone mcp-server-* bins
 *
 * Performance notes:
 * - Never unconditionally touches `.rs` sources (which previously forced Cargo
 *   to recompile and re-link ~2.9 GB of debug binaries on every `tauri:dev`).
 * - Skips invoking Cargo altogether when the staged `fileindexer_sidecar`
 *   binary already exists and is newer than its crate inputs.
 * - Artifact synthesis (Excel / Presentation / HTML) runs in-process inside
 *   `app_lib`, so the three 600 MB `mcp-server-*` binaries are skipped unless
 *   `--with-mcp` is explicitly passed.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const tauriDir = path.join(root, "src-tauri");
const fileIndexerDir = path.join(tauriDir, "crates/file-indexer");
const release = process.argv.includes("--release");
const force = process.argv.includes("--force");
const withMcp = process.argv.includes("--with-mcp");
const profile = release ? "release" : "debug";
const isWindows = process.platform === "win32";

const MCP_BINS = [
  "mcp-server-excel",
  "mcp-server-presentation",
  "mcp-server-html",
];

const MCP_SOURCES = [
  "src/bin/mcp_server_excel.rs",
  "src/bin/mcp_server_presentation.rs",
  "src/bin/mcp_server_html.rs",
];

function log(msg) {
  console.log(`[prepare-sidecars] ${msg}`);
}

function fail(msg) {
  console.error(`[prepare-sidecars] ${msg}`);
  process.exit(1);
}

function touch(filePath) {
  const now = new Date();
  try {
    fs.utimesSync(filePath, now, now);
  } catch {
    fs.closeSync(fs.openSync(filePath, "a"));
  }
}

function newestMtimeMs(targetPath) {
  let stat;
  try {
    stat = fs.statSync(targetPath);
  } catch {
    return 0;
  }
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  let newest = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (entry.name === "target" || entry.name === ".git" || entry.name === "node_modules") {
      continue;
    }
    const childMtime = newestMtimeMs(path.join(targetPath, entry.name));
    if (childMtime > newest) newest = childMtime;
  }
  return newest;
}

function run(cmd, args, cwd) {
  log(`$ ${cmd} ${args.join(" ")}`);
  const result = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    env: process.env,
    shell: isWindows,
  });
  if (result.error) {
    fail(result.error.message);
  }
  if (result.status !== 0) {
    fail(`command failed with exit code ${result.status}`);
  }
}

let cachedTriple = null;
function hostTriple() {
  if (cachedTriple) return cachedTriple;
  const result = spawnSync("rustc", ["-vV"], { encoding: "utf8" });
  if (result.status !== 0 || !result.stdout) {
    fail("failed to detect rustc host triple");
  }
  const match = result.stdout.match(/^host: (.+)$/m);
  if (!match) {
    fail("could not parse rustc host triple");
  }
  cachedTriple = match[1].trim();
  return cachedTriple;
}

function stagedExternalBinPath(binName) {
  const triple = hostTriple();
  const ext = isWindows ? ".exe" : "";
  return path.join(tauriDir, "bin", `${binName}-${triple}${ext}`);
}

function stageExternalBin(binName, builtPath) {
  const stagedPath = stagedExternalBinPath(binName);
  fs.mkdirSync(path.dirname(stagedPath), { recursive: true });
  fs.copyFileSync(builtPath, stagedPath);
  log(`ok ${path.relative(root, stagedPath)}`);
}

function isFileIndexerUpToDate() {
  if (force) return false;
  const fiExe = isWindows ? "fileindexer_sidecar.exe" : "fileindexer_sidecar";
  const fiBuilt = path.join(fileIndexerDir, "target", profile, fiExe);
  const staged = stagedExternalBinPath("fileindexer_sidecar");
  if (!fs.existsSync(fiBuilt) || !fs.existsSync(staged)) {
    return false;
  }
  const stagedMtime = Math.min(fs.statSync(fiBuilt).mtimeMs, fs.statSync(staged).mtimeMs);
  const inputsMtime = Math.max(
    newestMtimeMs(path.join(fileIndexerDir, "src")),
    newestMtimeMs(path.join(fileIndexerDir, "Cargo.toml")),
    newestMtimeMs(path.join(fileIndexerDir, "Cargo.lock")),
  );
  return stagedMtime >= inputsMtime;
}

function main() {
  if (isFileIndexerUpToDate()) {
    log(`FileIndexer sidecar (${profile}) is up to date — skipping rebuild`);
  } else {
    log(`building FileIndexer sidecar (${profile})…`);
    if (force) {
      touch(path.join(fileIndexerDir, "src/bin/fileindexer_sidecar.rs"));
    }
    run(
      "cargo",
      [
        "build",
        "--manifest-path",
        path.join(fileIndexerDir, "Cargo.toml"),
        ...(release ? ["--release"] : []),
        "--bin",
        "fileindexer_sidecar",
      ],
      tauriDir,
    );

    const fiExe = isWindows ? "fileindexer_sidecar.exe" : "fileindexer_sidecar";
    const fiBuilt = path.join(fileIndexerDir, "target", profile, fiExe);
    if (!fs.existsSync(fiBuilt)) {
      fail(`expected FileIndexer sidecar missing after build: ${fiBuilt}`);
    }
    stageExternalBin("fileindexer_sidecar", fiBuilt);
  }

  if (withMcp) {
    log(`building standalone MCP sidecars (${profile})…`);
    if (force) {
      for (const rel of MCP_SOURCES) {
        const abs = path.join(tauriDir, rel);
        if (!fs.existsSync(abs)) {
          fail(`missing sidecar source: ${rel}`);
        }
        touch(abs);
      }
    }

    const cargoArgs = ["build", ...(release ? ["--release"] : [])];
    for (const bin of MCP_BINS) {
      cargoArgs.push("--bin", bin);
    }
    run("cargo", cargoArgs, tauriDir);

    const outDir = path.join(tauriDir, "target", profile);
    for (const bin of MCP_BINS) {
      const exe = isWindows ? `${bin}.exe` : bin;
      const built = path.join(outDir, exe);
      if (!fs.existsSync(built)) {
        fail(`expected sidecar binary missing after build: ${built}`);
      }
      log(`ok ${path.relative(root, built)}`);
    }
  }

  log("done");
}

main();
