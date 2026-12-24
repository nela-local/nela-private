#!/usr/bin/env node
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { compilePresentation } from "./compile.js";
import { analyzeHtml } from "./html/analyze.js";
import { renderPreviewHtml } from "./preview.js";
import { scoreCandidate } from "./score.js";
import { validateDeckSpec } from "./validate.js";

const [command, ...rest] = process.argv.slice(2);
const args = readArgs(rest);

try {
  if (command === "validate") {
    const text = readFileSync(required(args, "input"), "utf8");
    if (args.strict === "true") {
      const scored = scoreCandidate({
        candidate: text,
        kind: args.kind === "slide" || args.kind === "deck" ? args.kind : "auto",
        assetRoot: args["asset-root"],
      });
      writeJson(args.diagnostics, scored);
      console.log(JSON.stringify(scored, null, 2));
      process.exit(scored.renderer_compatible ? 0 : 1);
    }
    const input = JSON.parse(text);
    const result = validateDeckSpec(input, true);
    const payload = { valid: result.errors.length === 0, errors: result.errors, warnings: result.warnings, repairs: result.repairs };
    writeJson(args.diagnostics, payload);
    console.log(JSON.stringify(payload, null, 2));
    process.exit(result.errors.length ? 1 : 0);
  }
  if (command === "compile" || command === "render") {
    const inputPath = required(args, "input");
    const input = JSON.parse(readFileSync(inputPath, "utf8"));
    const output = args.output ?? path.join(path.dirname(inputPath), "presentation.pptx");
    const result = await compilePresentation(input, {
      assetRoot: args["asset-root"] ?? path.dirname(inputPath),
      outputPath: output,
      strict: args.strict === "true",
    });
    if (result.ir && (command === "render" || args["preview-dir"] || args.ir)) {
      const previewDir = args["preview-dir"] ?? args["output-dir"] ?? path.join(path.dirname(output), "preview");
      mkdirSync(previewDir, { recursive: true });
      const pages = renderPreviewHtml(result.ir);
      pages.forEach((html, index) => writeFileSync(path.join(previewDir, `slide_${String(index + 1).padStart(3, "0")}.html`), html));
      writeFileSync(path.join(previewDir, "layout_ir.json"), JSON.stringify(result.ir, null, 2));
      result.diagnostics.preview_note = "HTML previews use compiler geometry. PNG export needs LibreOffice and is not required for PPTX generation.";
    }
    if (args.ir && result.ir) writeFileSync(args.ir, JSON.stringify(result.ir, null, 2));
    writeJson(args.diagnostics, result.diagnostics);
    console.log(JSON.stringify({
      valid: result.valid,
      output: result.pptxPath,
      slides: result.diagnostics.slide_count,
      errors: result.diagnostics.errors,
      warnings: result.diagnostics.warnings.filter((item) => item.severity === "warning"),
    }, null, 2));
    process.exit(result.valid ? 0 : 1);
  }
  if (command === "analyze-html") {
    const input = required(args, "input");
    const files = input.endsWith(".html") ? [input] : readdirSync(input).filter((file) => file.endsWith(".html")).map((file) => path.join(input, file));
    const reports = files.map((file) => ({ file, ...analyzeHtml(readFileSync(file, "utf8")) }));
    const output = args.output ?? "reference_design_report.json";
    writeFileSync(output, JSON.stringify({ reports }, null, 2));
    console.log(`Wrote ${output} (${reports.length} files)`);
    process.exit(0);
  }
  if (command === "gallery") {
    const dir = required(args, "fixtures");
    const out = args.output ?? "gallery";
    mkdirSync(out, { recursive: true });
    const files = readdirSync(dir).filter((file) => file.endsWith(".json"));
    const index: string[] = ["<!DOCTYPE html><meta charset='utf-8'><title>NELA compiler gallery</title><body style='font-family:Calibri,sans-serif'>"];
    for (const file of files) {
      const result = await compilePresentation(JSON.parse(readFileSync(path.join(dir, file), "utf8")), {
        assetRoot: dir,
        outputPath: path.join(out, file.replace(/\.json$/, ".pptx")),
      });
      const preview = result.ir ? renderPreviewHtml(result.ir)[0] : "";
      const previewName = file.replace(/\.json$/, ".html");
      if (preview) writeFileSync(path.join(out, previewName), preview);
      index.push(`<h2>${file} ${result.valid ? "ok" : "failed"}</h2>`);
      if (preview) index.push(`<iframe src="${previewName}" style="width:980px;height:560px;border:1px solid #ccc"></iframe>`);
    }
    index.push("</body>");
    writeFileSync(path.join(out, "index.html"), index.join("\n"));
    console.log(`Gallery written to ${out}`);
    process.exit(0);
  }
  usage();
  process.exit(2);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

function readArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token?.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      index += 1;
    } else {
      out[key] = "true";
    }
  }
  return out;
}

function required(args: Record<string, string>, key: string): string {
  const value = args[key];
  if (!value) throw new Error(`Missing --${key}`);
  return value;
}

function writeJson(file: string | undefined, value: unknown): void {
  if (!file) return;
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2));
}

function usage(): void {
  console.error(`nela-ppt validate --input deck.json
nela-ppt compile --input deck.json --output deck.pptx --diagnostics diagnostics.json
nela-ppt render --input deck.json --output-dir previews/
nela-ppt analyze-html --input references/ --output reference_design_report.json
nela-ppt gallery --fixtures fixtures --output gallery`);
}
