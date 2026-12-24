import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { referencedAssetIds, resolveAssets } from "./assets.js";
import { measureIr } from "./diagnostics.js";
import { SLIDE_SIZE } from "./geometry.js";
import { deckShell, layoutDeck } from "./layout/engine.js";
import { emitPptx } from "./pptx.js";
import { densityScale, resolveTheme } from "./themes.js";
import type { AspectRatio, CompileOptions, CompileResult, DeckSpec, Diagnostic } from "./types.js";
import { validateDeckSpec } from "./validate.js";

export async function compilePresentation(input: unknown, options: CompileOptions = {}): Promise<CompileResult> {
  const started = performance.now();
  const validationStarted = performance.now();
  const validation = validateDeckSpec(input, options.repair !== false);
  const validationMs = elapsed(validationStarted);
  const diagnosticsIn: Diagnostic[] = [...validation.errors, ...validation.warnings];
  if (!validation.spec || validation.errors.length) {
    return {
      valid: false,
      diagnostics: measureIr(undefined, diagnosticsIn, validation.repairs, emptyTiming(validationMs)),
    };
  }
  if (options.strict && validation.repairs.length) {
    const strictErrors: Diagnostic[] = validation.repairs.map((repair) => ({
      code: "STRICT_REPAIR_REJECTED",
      path: repair.path,
      message: repair.message,
      severity: "error",
    }));
    return {
      valid: false,
      spec: validation.spec,
      diagnostics: measureIr(undefined, [...diagnosticsIn, ...strictErrors], validation.repairs, emptyTiming(validationMs)),
    };
  }
  const spec = resolveContentDatasets(validation.spec, diagnosticsIn);
  const assetRoot = options.assetRoot || process.cwd();
  const assets = resolveAssets(spec.assets, assetRoot, referencedAssetIds(spec.slides));
  diagnosticsIn.push(...assets.diagnostics);
  if (diagnosticsIn.some((item) => item.severity === "error")) {
    return {
      valid: false,
      spec,
      diagnostics: finish(undefined, diagnosticsIn, validation.repairs, validationMs, 0, 0),
    };
  }
  const layoutStarted = performance.now();
  const theme = resolveTheme(spec.theme, spec.style);
  if (theme.aliasFrom) {
    validation.repairs.push({ code: "NORMALIZED_THEME", path: "theme", message: `${theme.aliasFrom} resolved to ${theme.theme.id}` });
  } else if (spec.theme && spec.theme !== theme.theme.id && !theme.theme.aliases.includes(spec.theme)) {
    diagnosticsIn.push({
      code: "UNKNOWN_THEME",
      path: "theme",
      message: `Unknown theme ${spec.theme}. Using corporate_light.`,
      severity: "warning",
    });
  }
  const size = SLIDE_SIZE[(spec.aspect_ratio as AspectRatio) || "16:9"];
  const density = densityScale(spec.style?.density);
  const slides = layoutDeck(spec.slides, {
    slideW: size.w,
    slideH: size.h,
    theme: theme.theme,
    margin: density.margin,
    gutter: density.gutter,
    pad: density.pad,
    assets: assets.assets,
    datasets: spec.datasets ?? {},
    content: spec.content ?? {},
    diagnostics: diagnosticsIn,
  });
  const ir = deckShell(spec.title, theme.theme.id, size.w, size.h, spec.author, slides);
  const layoutMs = elapsed(layoutStarted);
  if (diagnosticsIn.some((item) => item.severity === "error")) {
    return { valid: false, spec, ir, diagnostics: finish(ir, diagnosticsIn, validation.repairs, validationMs, layoutMs, 0) };
  }
  const pptxStarted = performance.now();
  const pptx = await emitPptx(ir);
  const pptxMs = elapsed(pptxStarted);
  if (options.outputPath) {
    mkdirSync(path.dirname(path.resolve(options.outputPath)), { recursive: true });
    writeFileSync(options.outputPath, pptx);
  }
  const diagnostics = finish(ir, diagnosticsIn, validation.repairs, validationMs, layoutMs, pptxMs);
  diagnostics.pptx_bytes = pptx.length;
  diagnostics.timing_ms.total = elapsed(started);
  if (options.seed != null) {
    diagnostics.warnings = [...diagnostics.warnings, {
      code: "SEED_RECORDED",
      path: "",
      message: `seed ${options.seed} recorded; layout is deterministic and does not use the seed`,
      severity: "info",
    }];
  }
  return {
    valid: diagnostics.compile_success,
    spec,
    ir,
    pptx,
    pptxPath: options.outputPath,
    diagnostics,
  };
}

export async function compileCandidate(candidateJson: unknown, options: CompileOptions = {}) {
  const result = await compilePresentation(candidateJson, options);
  return {
    valid: result.valid,
    pptxPath: result.pptxPath,
    pptx: result.pptx,
    previewImages: [] as string[],
    diagnostics: result.diagnostics,
    ir: result.ir,
  };
}

function resolveContentDatasets(spec: DeckSpec, diagnostics: Diagnostic[]): DeckSpec {
  for (const [id, dataset] of Object.entries(spec.datasets ?? {})) {
    if (!dataset.columns?.length || !dataset.rows) {
      diagnostics.push({ code: "INVALID_DATASET", path: `datasets.${id}`, message: "Dataset requires columns and rows", severity: "error" });
    }
  }
  return spec;
}

function finish(ir: CompileResult["ir"], items: Diagnostic[], repairs: CompileResult["diagnostics"]["repairs"], validation: number, layout: number, pptx: number) {
  const diagnostics = measureIr(ir, items, repairs, {
    validation: Math.round(validation),
    layout: Math.round(layout),
    pptx_generation: Math.round(pptx),
    total: Math.round(validation + layout + pptx),
  });
  const schemaCodes = new Set(["UNSUPPORTED_SCHEMA_VERSION", "MISSING_FIELD", "INVALID_TYPE", "INVALID_ASPECT", "UNSUPPORTED_LAYOUT", "DUPLICATE_ID", "MISSING_CONTENT", "INVALID_COORDINATE", "DIAGRAM_TOO_COMPLEX"]);
  diagnostics.schema_valid = !items.some((item) => item.severity === "error" && schemaCodes.has(item.code));
  diagnostics.compile_success = Boolean(ir) && !items.some((item) => item.severity === "error") && diagnostics.out_of_bounds_elements === 0;
  return diagnostics;
}

function emptyTiming(validation: number): CompileResult["diagnostics"]["timing_ms"] {
  return { validation: Math.round(validation), layout: 0, pptx_generation: 0, total: Math.round(validation) };
}

function elapsed(started: number): number {
  return performance.now() - started;
}
