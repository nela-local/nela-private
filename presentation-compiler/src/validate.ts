import { LIMITS } from "./limits.js";
import { SCHEMA_VERSION, type DeckSpec, type Diagnostic, type LayoutName, type Repair, type SlideSpec } from "./types.js";

export const LAYOUTS = new Set<LayoutName>([
  "title", "section", "agenda", "body", "columns", "bullets", "numbered", "takeaways",
  "quote", "callouts", "definition", "faq", "problem_solution", "before_after", "executive_summary",
  "cards", "stat", "comparison", "matrix", "swot", "pros_cons", "process", "timeline", "roadmap",
  "funnel", "diagram", "chart", "chart_comparison", "table", "image_text", "image_grid", "closing", "freeform",
]);

const LAYOUT_ALIASES: Record<string, LayoutName> = {
  TITLE: "title",
  SECTION: "section",
  BULLET: "bullets",
  BULLETS: "bullets",
  TWO_COLUMN: "columns",
  IMAGE_LEFT: "image_text",
  STAT: "stat",
  QUOTE: "quote",
  CARDS: "cards",
  COMPARISON: "comparison",
  CENTERED: "closing",
  title_slide: "title",
  chart_focus: "chart",
  custom_composition: "freeform",
};

const ASPECTS = new Set(["16:9", "4:3", "16:10"]);

export interface ValidationResult {
  spec?: DeckSpec;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  repairs: Repair[];
}

export function validateDeckSpec(input: unknown, repair = true): ValidationResult {
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  const repairs: Repair[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { errors: [error("INVALID_TYPE", "", "DeckSpec must be an object")], warnings, repairs };
  }
  const raw = input as Record<string, unknown>;
  if (raw.schema_version !== SCHEMA_VERSION) {
    errors.push(error(
      "UNSUPPORTED_SCHEMA_VERSION",
      "schema_version",
      `Expected schema_version ${SCHEMA_VERSION}`,
      "Emit schema_version 1.0.0. There is no silent migration.",
    ));
  }
  if (typeof raw.title !== "string" || !raw.title.trim()) {
    errors.push(error("MISSING_FIELD", "title", "title is required"));
  }
  let aspect = typeof raw.aspect_ratio === "string" ? raw.aspect_ratio : "16:9";
  if (aspect === "16x9") {
    if (repair) {
      aspect = "16:9";
      repairs.push({ code: "NORMALIZED_ASPECT", path: "aspect_ratio", message: "16x9 normalized to 16:9" });
    }
  }
  if (!ASPECTS.has(aspect)) {
    errors.push(error("INVALID_ASPECT", "aspect_ratio", `Unsupported aspect ratio ${aspect}`));
    aspect = "16:9";
  } else if (raw.aspect_ratio == null && repair) {
    repairs.push({ code: "DEFAULT_APPLIED", path: "aspect_ratio", message: "Defaulted aspect_ratio to 16:9" });
  }
  if (!Array.isArray(raw.slides) || raw.slides.length === 0) {
    errors.push(error("MISSING_FIELD", "slides", "slides must be a non-empty array"));
    return { errors, warnings, repairs };
  }
  if (raw.slides.length > LIMITS.slides) {
    warnings.push(warn("SLIDE_LIMIT", "slides", `Deck has ${raw.slides.length} slides; recommended maximum is ${LIMITS.slides}`));
  }
  const slides: SlideSpec[] = [];
  const seen = new Set<string>();
  raw.slides.forEach((item, index) => {
    const path = `slides[${index}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(error("INVALID_TYPE", path, "Slide must be an object"));
      return;
    }
    const slide = { ...(item as SlideSpec) };
    const layoutRaw = String(slide.layout ?? "");
    const aliased = LAYOUT_ALIASES[layoutRaw] ?? (LAYOUTS.has(layoutRaw as LayoutName) ? layoutRaw as LayoutName : undefined);
    if (!aliased) {
      errors.push(error("UNSUPPORTED_LAYOUT", `${path}.layout`, `Unsupported layout ${layoutRaw || "(missing)"}`));
    } else if (aliased !== layoutRaw) {
      if (!repair) {
        errors.push(error("UNSUPPORTED_LAYOUT", `${path}.layout`, `Layout alias ${layoutRaw} requires repair mode`));
      } else {
        slide.layout = aliased;
        repairs.push({ code: "NORMALIZED_LAYOUT", path: `${path}.layout`, message: `${layoutRaw} normalized to ${aliased}` });
      }
    }
    if (!slide.id) {
      if (!repair) errors.push(error("MISSING_FIELD", `${path}.id`, "slide id is required"));
      else {
        slide.id = `s${index + 1}`;
        repairs.push({ code: "DEFAULT_APPLIED", path: `${path}.id`, message: `Assigned id ${slide.id}` });
      }
    } else if (seen.has(slide.id)) {
      errors.push(error("DUPLICATE_ID", `${path}.id`, `Duplicate slide id ${slide.id}`));
    } else {
      seen.add(slide.id);
    }
    checkSlideContent(slide, path, errors, warnings);
    slides.push(slide);
  });
  if (errors.some((item) => item.code === "UNSUPPORTED_SCHEMA_VERSION" || item.code === "MISSING_FIELD" && item.path === "title")) {
    return { errors, warnings, repairs };
  }
  const spec: DeckSpec = {
    ...(raw as unknown as DeckSpec),
    schema_version: SCHEMA_VERSION,
    title: String(raw.title ?? ""),
    aspect_ratio: aspect as DeckSpec["aspect_ratio"],
    theme: typeof raw.theme === "string" ? raw.theme : "corporate_light",
    slides,
  };
  if (typeof raw.theme !== "string" && repair) {
    repairs.push({ code: "DEFAULT_APPLIED", path: "theme", message: "Defaulted theme to corporate_light" });
  }
  return { spec, errors, warnings, repairs };
}

function checkSlideContent(slide: SlideSpec, path: string, errors: Diagnostic[], warnings: Diagnostic[]): void {
  const layout = String(slide.layout);
  const need = (ok: boolean, field: string, message: string) => {
    if (!ok) errors.push(error("MISSING_CONTENT", `${path}.${field}`, message));
  };
  if (layout === "title" || layout === "section" || layout === "closing") {
    need(Boolean(slide.title || slide.message), "title", "title or message is required");
  }
  if (layout === "comparison" || layout === "before_after" || layout === "problem_solution") {
    const left = slide.left ?? slide.before ?? slide.problem;
    const right = slide.right ?? slide.after ?? slide.solution;
    need(Boolean(left && right), "left", "both sides are required");
  }
  if (layout === "cards" || layout === "stat") {
    need(Boolean(slide.cards?.length), "cards", "cards are required");
    if ((slide.cards?.length ?? 0) > LIMITS.cards) warnings.push(warn("CARD_LIMIT", `${path}.cards`, `More than ${LIMITS.cards} cards`));
  }
  if (layout === "process" || layout === "timeline" || layout === "roadmap" || layout === "funnel") {
    need(Boolean(slide.steps?.length), "steps", "steps are required");
    if ((slide.steps?.length ?? 0) > LIMITS.steps) warnings.push(warn("STEP_LIMIT", `${path}.steps`, `More than ${LIMITS.steps} steps`));
  }
  if (layout === "chart" || layout === "chart_comparison") {
    const charts = slide.charts ?? (slide.chart ? [slide.chart] : []);
    need(charts.length > 0, "chart", "chart is required");
    for (const chart of charts) {
      if (!chart.data_ref || !chart.x || !chart.y?.length) {
        errors.push(error("MISSING_CONTENT", `${path}.chart`, "chart requires data_ref, x, and y"));
      }
      if ((chart.y?.length ?? 0) > LIMITS.chartSeries) {
        warnings.push(warn("CHART_SERIES_LIMIT", `${path}.chart.y`, `More than ${LIMITS.chartSeries} series`));
      }
    }
  }
  if (layout === "table") {
    need(Boolean((slide.columns && slide.rows) || slide.data_ref), "columns", "table requires columns and rows, or data_ref");
  }
  if (layout === "image_text" || layout === "image_grid") {
    need(Boolean(slide.asset_id || slide.asset_ids?.length), "asset_id", "an image asset id is required");
  }
  if (layout === "diagram") {
    need(Boolean(slide.nodes?.length), "nodes", "diagram nodes are required");
    if ((slide.nodes?.length ?? 0) > LIMITS.diagramNodes || (slide.edges?.length ?? 0) > LIMITS.diagramEdges) {
      errors.push(error(
        "DIAGRAM_TOO_COMPLEX",
        `${path}.nodes`,
        `Diagram exceeds v1 limits (${LIMITS.diagramNodes} nodes, ${LIMITS.diagramEdges} edges)`,
        "Split the diagram or use a simpler process layout.",
      ));
    }
  }
  if (layout === "freeform") {
    need(Boolean(slide.elements?.length), "elements", "freeform elements are required");
    slide.elements?.forEach((element, index) => {
      if (!Array.isArray(element.box) || element.box.length !== 4 || element.box.some((n) => typeof n !== "number" || n < 0 || n > 1000)) {
        errors.push(error("INVALID_COORDINATE", `${path}.elements[${index}].box`, "box must be four numbers in the 0–1000 grid"));
      }
    });
  }
  if (layout === "swot") {
    need(Boolean(slide.strengths || slide.weaknesses || slide.opportunities || slide.threats), "strengths", "SWOT lists are required");
  }
  if ((slide.title?.length ?? 0) > LIMITS.titleChars) {
    warnings.push(warn("TITLE_LENGTH", `${path}.title`, `Title exceeds ${LIMITS.titleChars} characters`));
  }
  if ((slide.points?.length ?? 0) > LIMITS.points) {
    warnings.push(warn("POINT_LIMIT", `${path}.points`, `More than ${LIMITS.points} points`));
  }
}

function error(code: string, path: string, message: string, suggestion?: string): Diagnostic {
  return { code, path, message, severity: "error", suggestion };
}

function warn(code: string, path: string, message: string): Diagnostic {
  return { code, path, message, severity: "warning" };
}

export function assembleSlides(deck: Omit<DeckSpec, "slides">, slides: SlideSpec[]): DeckSpec {
  return { ...deck, slides };
}
