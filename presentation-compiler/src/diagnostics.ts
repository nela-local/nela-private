import { area, intersects, outside } from "./geometry.js";
import type { CompileDiagnostics, DeckIR, Diagnostic, Repair } from "./types.js";

export function measureIr(ir: DeckIR | undefined, prior: Diagnostic[], repairs: Repair[], timing: CompileDiagnostics["timing_ms"]): CompileDiagnostics {
  const errors = prior.filter((item) => item.severity === "error");
  const warnings = prior.filter((item) => item.severity !== "error");
  const slides = ir?.slides ?? [];
  const elements = slides.flatMap((slide) => slide.elements);
  const slideBox = { x: 0, y: 0, w: ir?.width ?? 0, h: ir?.height ?? 0 };
  let outOfBounds = 0;
  let overlaps = 0;
  let overflow = 0;
  const fonts: number[] = [];
  for (const slide of slides) {
    const checked = slide.elements.filter((element) => element.kind !== "connector");
    checked.forEach((element) => {
      if (element.fontSize) fonts.push(element.fontSize);
      if (element.overflow) overflow += 1;
      if (outside(element.box, slideBox)) outOfBounds += 1;
    });
    const texts = checked.filter((element) => (element.kind === "text" || element.kind === "shape") && !element.allowOverlap && area(element.box) > 0.05);
    for (let i = 0; i < texts.length; i += 1) {
      for (let j = i + 1; j < texts.length; j += 1) {
        const a = texts[i]!;
        const b = texts[j]!;
        if (a.kind === "shape" && b.kind === "shape") continue;
        if (intersects(a.box, b.box, 0.04) && a.kind === "text" && b.kind === "text") overlaps += 1;
      }
    }
  }
  const missingAssets = prior.filter((item) => item.code === "MISSING_ASSET").length;
  const corrections = repairs.length + prior.filter((item) => item.code === "FONT_REDUCED").length;
  return {
    schema_valid: !errors.some((item) => item.code.startsWith("UNSUPPORTED") || item.code === "MISSING_FIELD" || item.code === "INVALID_TYPE" || item.code === "INVALID_ASPECT" || item.code === "DUPLICATE_ID" || item.code === "MISSING_CONTENT"),
    compile_success: Boolean(ir) && errors.length === 0 && outOfBounds === 0,
    slide_count: slides.length,
    element_count: elements.length,
    out_of_bounds_elements: outOfBounds,
    text_overflow_count: overflow,
    unintended_overlap_count: overlaps,
    missing_assets: missingAssets,
    rasterized_slide_count: 0,
    min_font_size: fonts.length ? Math.min(...fonts) : null,
    average_font_size: fonts.length ? Math.round((fonts.reduce((sum, size) => sum + size, 0) / fonts.length) * 10) / 10 : null,
    auto_layout_corrections: corrections,
    warnings,
    errors,
    repairs,
    unsupported: prior.filter((item) => item.code.startsWith("DIAGRAM") || item.code === "APPROXIMATE_SHAPE" || item.code === "UNSUPPORTED_LAYOUT"),
    timing_ms: timing,
  };
}
