export { compileCandidate, compilePresentation } from "./compile.js";
export { fromPresentationPlan } from "./legacy.js";
export { analyzeHtml } from "./html/analyze.js";
export { renderPreviewHtml } from "./preview.js";
export { THEMES, resolveTheme } from "./themes.js";
export { SCHEMA_VERSION } from "./types.js";
export { validateDeckSpec } from "./validate.js";
export type {
  CompileDiagnostics,
  CompileOptions,
  CompileResult,
  DeckIR,
  DeckSpec,
  SlideDocument,
  SlideIR,
  SlideSpec,
} from "./types.js";
