import { referencedAssetIds, resolveAssets } from "./assets.js";
import { themeKnown } from "./themes.js";
import { SCHEMA_VERSION, type DatasetSpec, type DeckSpec, type Diagnostic, type SlideSpec } from "./types.js";
import { validateDeckSpec } from "./validate.js";

const MAX_CANDIDATE_CHARS = 200_000;

const SCHEMA_CODES = new Set([
  "INVALID_TYPE",
  "UNSUPPORTED_SCHEMA_VERSION",
  "MISSING_FIELD",
  "UNSUPPORTED_LAYOUT",
  "DUPLICATE_ID",
  "INVALID_ASPECT",
  "INVALID_COORDINATE",
  "UNSUPPORTED_VARIANT",
  "UNKNOWN_THEME",
]);

const VARIANTS: Record<string, string[]> = {
  title: ["minimal", "hero", "editorial", "gradient", "split", "image_overlay", "branded", "centered", "left"],
  section: ["chapter", "minimal"],
  columns: ["two", "three"],
  cards: ["two", "three_column", "four", "compact", "balanced", "spacious"],
  stat: ["large_number", "compact", "balanced"],
  comparison: ["balanced_cards", "versus"],
  process: ["horizontal_steps", "vertical", "chevron"],
  timeline: ["horizontal", "vertical"],
  roadmap: ["horizontal", "vertical"],
  diagram: ["flow", "hierarchy", "hub", "layers", "pyramid", "venn"],
  image_text: ["image_left", "image_right"],
  closing: ["takeaway", "thanks", "qa", "contact", "references", "next_steps", "cta"],
};

export interface ScoreRequest {
  candidate: string;
  kind?: "auto" | "slide" | "deck";
  expectedSlideCount?: number;
  expectedSchemaVersion?: string;
  requiredContentIds?: string[];
  requiredNumbers?: string[];
  assetRoot?: string;
}

export interface ScoreResult {
  json_parse_valid: boolean;
  extracted_json_valid: boolean;
  schema_valid: boolean;
  semantic_valid: boolean;
  complete: boolean;
  renderer_compatible: boolean;
  kind: "slide" | "deck" | "unknown";
  slide_count: number | null;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  repairs: [];
  validation_time_ms: number;
}

export function scoreCandidate(request: ScoreRequest): ScoreResult {
  const started = performance.now();
  const empty = (partial: Partial<ScoreResult>): ScoreResult => ({
    json_parse_valid: false,
    extracted_json_valid: false,
    schema_valid: false,
    semantic_valid: false,
    complete: false,
    renderer_compatible: false,
    kind: "unknown",
    slide_count: null,
    errors: [],
    warnings: [],
    repairs: [],
    validation_time_ms: elapsed(started),
    ...partial,
  });
  if (request.candidate.length > MAX_CANDIDATE_CHARS) {
    return empty({
      errors: [diag("INPUT_TOO_LARGE", "", `Candidate exceeds ${MAX_CANDIDATE_CHARS} characters`)],
    });
  }
  const parsed = strictParse(request.candidate);
  if (!parsed.ok) {
    return empty({
      extracted_json_valid: parsed.extracted,
      errors: [diag("INVALID_JSON", "", "The raw completion is not one JSON object")],
    });
  }
  const kind = detectKind(parsed.value, request.kind ?? "auto");
  if (kind === "unknown") {
    return empty({
      json_parse_valid: true,
      errors: [diag("INVALID_TYPE", "", "JSON is neither a DeckSpec nor a SlideSpec")],
    });
  }
  const deck = kind === "slide" ? wrapSlide(parsed.value) : (parsed.value as DeckSpec);
  const structural = validateDeckSpec(deck, false);
  const errors = [...structural.errors];
  const warnings = [...structural.warnings];
  if (kind === "deck") {
    const version = request.expectedSchemaVersion ?? SCHEMA_VERSION;
    if ((parsed.value as DeckSpec).schema_version !== version) {
      errors.push(diag("UNSUPPORTED_SCHEMA_VERSION", "schema_version", `Expected schema_version ${version}`));
    }
    if (typeof (parsed.value as DeckSpec).theme !== "string") {
      errors.push(diag("MISSING_FIELD", "theme", "Strict deck validation requires an explicit theme"));
    } else if (!themeKnown((parsed.value as DeckSpec).theme)) {
      errors.push(diag("UNKNOWN_THEME", "theme", `Unknown theme ${(parsed.value as DeckSpec).theme}`));
    }
  }
  for (const [index, slide] of (deck.slides ?? []).entries()) {
    if (slide.variant && !(VARIANTS[String(slide.layout)] ?? []).includes(slide.variant)) {
      errors.push(diag("UNSUPPORTED_VARIANT", `slides[${index}].variant`, `Unsupported variant ${slide.variant} for ${slide.layout}`));
    }
  }
  if (structural.spec) semanticChecks(structural.spec, errors, request.assetRoot);
  const schemaErrors = errors.filter((item) => SCHEMA_CODES.has(item.code));
  const semanticErrors = errors.filter((item) => !SCHEMA_CODES.has(item.code) && !item.code.startsWith("SLIDE_") && item.code !== "MISSING_NUMBER" && item.code !== "MISSING_REQUIRED_CONTENT");
  const schemaValid = schemaErrors.length === 0;
  if (schemaValid && structural.spec) completenessChecks(structural.spec, request, errors);
  const completenessErrors = errors.filter((item) => item.code === "SLIDE_COUNT" || item.code === "MISSING_NUMBER" || item.code === "MISSING_REQUIRED_CONTENT" || item.code === "EMPTY_SLIDE_CONTENT");
  const semanticValid = schemaValid && semanticErrors.length === 0;
  const complete = semanticValid && completenessErrors.length === 0;
  return {
    json_parse_valid: true,
    extracted_json_valid: true,
    schema_valid: schemaValid,
    semantic_valid: semanticValid,
    complete,
    renderer_compatible: complete,
    kind,
    slide_count: structural.spec?.slides.length ?? null,
    errors,
    warnings,
    repairs: [],
    validation_time_ms: elapsed(started),
  };
}

function semanticChecks(spec: DeckSpec, errors: Diagnostic[], assetRoot?: string): void {
  const content = spec.content ?? {};
  const datasets = spec.datasets ?? {};
  spec.slides.forEach((slide, index) => {
    const path = `slides[${index}]`;
    if (slide.content_ref && !content[slide.content_ref]) {
      errors.push(diag("MISSING_CONTENT_REF", `${path}.content_ref`, `Unknown content reference ${slide.content_ref}`));
    }
    const charts = slide.charts ?? (slide.chart ? [slide.chart] : []);
    for (const chart of charts) {
      checkDataset(datasets[chart.data_ref], chart.data_ref, chart.x, chart.y, `${path}.chart`, errors);
    }
    if (slide.data_ref && (slide.layout === "table" || slide.layout === "matrix")) {
      checkDataset(datasets[slide.data_ref], slide.data_ref, undefined, [], `${path}.data_ref`, errors);
    }
    meaningfulSides(slide, path, errors);
  });
  const ids = referencedAssetIds(spec.slides);
  if (ids.size) {
    const known = new Set((spec.assets ?? []).map((asset) => asset.id));
    for (const id of ids) {
      if (!known.has(id)) errors.push(diag("MISSING_ASSET", `asset:${id}`, `Slide references unknown asset ${id}`));
    }
    if (assetRoot && [...ids].every((id) => known.has(id))) {
      for (const item of resolveAssets(spec.assets, assetRoot, ids).diagnostics) errors.push(item);
    }
  }
}

function checkDataset(dataset: DatasetSpec | undefined, id: string, x: string | undefined, y: string[], path: string, errors: Diagnostic[]): void {
  if (!dataset) {
    errors.push(diag("MISSING_DATASET", path, `Unknown dataset ${id}`));
    return;
  }
  if (x && !dataset.columns.includes(x)) errors.push(diag("MISSING_COLUMN", path, `Column ${x} is not in ${id}`));
  for (const name of y) {
    const index = dataset.columns.indexOf(name);
    if (index < 0) {
      errors.push(diag("MISSING_COLUMN", path, `Column ${name} is not in ${id}`));
      continue;
    }
    if (dataset.rows.some((row) => !Number.isFinite(typeof row[index] === "number" ? row[index] : Number(row[index])))) {
      errors.push(diag("INVALID_CHART_VALUE", path, `Non-numeric chart value in ${name}`));
    }
  }
}

function meaningfulSides(slide: SlideSpec, path: string, errors: Diagnostic[]): void {
  if (!["comparison", "before_after", "problem_solution"].includes(String(slide.layout))) return;
  const left = slide.left ?? slide.before ?? slide.problem;
  const right = slide.right ?? slide.after ?? slide.solution;
  if (left && !sideHasContent(left)) errors.push(diag("MISSING_CONTENT", `${path}.left`, "Comparison side has no content"));
  if (right && !sideHasContent(right)) errors.push(diag("MISSING_CONTENT", `${path}.right`, "Comparison side has no content"));
}

function sideHasContent(side: { heading?: string; points?: string[]; body?: string }): boolean {
  return Boolean(side.heading?.trim() || side.body?.trim() || side.points?.some((point) => point.trim()));
}

function completenessChecks(spec: DeckSpec, request: ScoreRequest, errors: Diagnostic[]): void {
  if (request.expectedSlideCount != null && spec.slides.length !== request.expectedSlideCount) {
    errors.push(diag("SLIDE_COUNT", "slides", `Expected ${request.expectedSlideCount} slides, found ${spec.slides.length}`));
  }
  spec.slides.forEach((slide, index) => {
    if (!slideHasWords(slide)) errors.push(diag("EMPTY_SLIDE_CONTENT", `slides[${index}]`, "Slide has no text content"));
  });
  for (const id of request.requiredContentIds ?? []) {
    const present = Boolean(spec.content?.[id]) || spec.slides.some((slide) => slide.content_ref === id);
    if (!present) errors.push(diag("MISSING_REQUIRED_CONTENT", "content", `Required content id ${id} is absent`));
  }
  for (const value of request.requiredNumbers ?? []) {
    if (!request.candidate.includes(value)) errors.push(diag("MISSING_NUMBER", "", `Required value ${value} is not in the raw completion`));
  }
}

function slideHasWords(slide: SlideSpec): boolean {
  const blobs = [
    slide.title, slide.subtitle, slide.body, slide.message, slide.term, slide.definition,
    ...(slide.points ?? []),
    ...(slide.cards ?? []).flatMap((card) => [card.heading, card.body, card.value, ...(card.points ?? [])]),
    ...(slide.steps ?? []).flatMap((step) => [step.label, step.detail]),
  ];
  return blobs.some((item) => typeof item === "string" && item.trim().length > 0);
}

function detectKind(value: unknown, requested: "auto" | "slide" | "deck"): "slide" | "deck" | "unknown" {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "unknown";
  const record = value as Record<string, unknown>;
  if (requested === "deck" || (requested === "auto" && Array.isArray(record.slides))) return "deck";
  if (requested === "slide" || (requested === "auto" && typeof record.layout === "string")) return "slide";
  if (record.slide && typeof record.slide === "object") return "slide";
  return "unknown";
}

function wrapSlide(value: unknown): DeckSpec {
  const record = value as Record<string, unknown>;
  const slide = (record.slide && typeof record.slide === "object" ? record.slide : record) as SlideSpec;
  return {
    schema_version: SCHEMA_VERSION,
    title: "slide",
    aspect_ratio: "16:9",
    theme: "corporate_light",
    slides: [slide],
  };
}

function strictParse(text: string): { ok: boolean; value?: unknown; extracted: boolean } {
  const trimmed = text.trim();
  const fenced = /```/.test(trimmed);
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return { ok: false, extracted: extractedOk(trimmed) };
  }
  if (fenced) return { ok: false, extracted: extractedOk(trimmed) };
  try {
    return { ok: true, value: JSON.parse(trimmed), extracted: true };
  } catch {
    return { ok: false, extracted: extractedOk(trimmed) };
  }
}

function extractedOk(text: string): boolean {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return false;
  try {
    JSON.parse(match[0]);
    return true;
  } catch {
    return false;
  }
}

function diag(code: string, path: string, message: string): Diagnostic {
  return { code, path, message, severity: "error" };
}

function elapsed(started: number): number {
  return Math.round((performance.now() - started) * 10) / 10;
}
