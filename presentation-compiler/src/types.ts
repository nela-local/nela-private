/** Model-facing DeckSpec and compiler IR. Schema version 1.0.0. */

export const SCHEMA_VERSION = "1.0.0";

export type AspectRatio = "16:9" | "4:3" | "16:10";
export type Density = "compact" | "balanced" | "spacious";
export type EmphasisLevel = "low" | "normal" | "high";
export type Alignment = "left" | "center" | "right";

export interface StyleMods {
  density?: Density;
  emphasis?: EmphasisLevel;
  alignment?: Alignment;
  /** Semantic accent name or a brand hex color (#RGB or #RRGGBB). */
  accent?: string;
}

export interface AssetSpec {
  id: string;
  type: "image";
  /** Path relative to the asset root. The model must not emit absolute paths or base64. */
  path: string;
  alt?: string;
}

export interface ContentBlock {
  text?: string;
  value?: string;
  points?: string[];
  heading?: string;
  source_id?: string;
}

export interface DatasetSpec {
  columns: string[];
  rows: (string | number)[][];
}

export interface CardSpec {
  heading?: string;
  body?: string;
  value?: string;
  points?: string[];
  icon?: string;
}

export interface SideSpec {
  heading?: string;
  points?: string[];
  body?: string;
}

export interface StepSpec {
  label: string;
  detail?: string;
}

export interface DiagramNode {
  id: string;
  label: string;
  role?: "root" | "primary" | "secondary";
  group?: string;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
}

export interface FreeformElement {
  type: "text" | "shape" | "image";
  text?: string;
  shape?: "rect" | "round_rect" | "ellipse" | "line" | "arrow";
  /** Normalized [x, y, width, height] on a 0–1000 slide grid. */
  box: [number, number, number, number];
  style?: "title" | "body" | "caption" | "stat";
  fill?: string;
  asset_id?: string;
}

export type LayoutName =
  | "title"
  | "section"
  | "agenda"
  | "body"
  | "columns"
  | "bullets"
  | "numbered"
  | "takeaways"
  | "quote"
  | "callouts"
  | "definition"
  | "faq"
  | "problem_solution"
  | "before_after"
  | "executive_summary"
  | "cards"
  | "stat"
  | "comparison"
  | "matrix"
  | "swot"
  | "pros_cons"
  | "process"
  | "timeline"
  | "roadmap"
  | "funnel"
  | "diagram"
  | "chart"
  | "chart_comparison"
  | "table"
  | "image_text"
  | "image_grid"
  | "closing"
  | "freeform";

export interface ChartSpec {
  type: "bar" | "bar_h" | "grouped_bar" | "stacked_bar" | "line" | "area" | "pie" | "donut" | "scatter";
  data_ref: string;
  x: string;
  y: string[];
  insight?: string;
}

export interface SlideSpec {
  id?: string;
  layout: LayoutName | string;
  variant?: string;
  title?: string;
  subtitle?: string;
  body?: string;
  message?: string;
  attribution?: string;
  notes?: string;
  style?: StyleMods;
  content_ref?: string;
  points?: string[];
  items?: { label: string; detail?: string }[];
  cards?: CardSpec[];
  left?: SideSpec;
  right?: SideSpec;
  center?: SideSpec;
  emphasis?: "left" | "right" | "center" | "none";
  steps?: StepSpec[];
  nodes?: DiagramNode[];
  edges?: DiagramEdge[];
  direction?: "horizontal" | "vertical";
  chart?: ChartSpec;
  charts?: ChartSpec[];
  columns?: string[];
  rows?: (string | number)[][];
  data_ref?: string;
  highlight?: { row?: number; column?: number };
  footnote?: string;
  asset_id?: string;
  asset_ids?: string[];
  caption?: string;
  fit?: "contain" | "cover";
  elements?: FreeformElement[];
  strengths?: string[];
  weaknesses?: string[];
  opportunities?: string[];
  threats?: string[];
  pros?: string[];
  cons?: string[];
  term?: string;
  definition?: string;
  before?: SideSpec;
  after?: SideSpec;
  problem?: SideSpec;
  solution?: SideSpec;
  contact?: { name?: string; detail?: string }[];
  references?: string[];
  kicker?: string;
}

export interface DeckSpec {
  schema_version: string;
  title: string;
  aspect_ratio?: AspectRatio | string;
  theme?: string;
  language?: string;
  audience?: string;
  purpose?: string;
  author?: string;
  style?: StyleMods;
  assets?: AssetSpec[];
  content?: Record<string, ContentBlock>;
  datasets?: Record<string, DatasetSpec>;
  slides: SlideSpec[];
}

/** Standalone slide document used when the SLM emits one slide at a time. */
export interface SlideDocument {
  schema_version: string;
  theme?: string;
  aspect_ratio?: AspectRatio | string;
  style?: StyleMods;
  slide: SlideSpec;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type IrKind = "text" | "shape" | "image" | "table" | "chart" | "connector";

export interface IrElement {
  id: string;
  kind: IrKind;
  box: Box;
  z: number;
  /** When true, overlap checks ignore this element (backgrounds, connectors). */
  allowOverlap?: boolean;
  text?: string;
  /** caption is a footer, kicker, or page number. It is not body copy. */
  role?: "hero" | "title" | "subtitle" | "heading" | "body" | "caption" | "stat";
  paragraphs?: string[];
  fontFace?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  align?: Alignment;
  valign?: "top" | "middle" | "bottom";
  fill?: string;
  fillTransparency?: number;
  gradient?: { colors: [string, string]; angle: number };
  lineColor?: string;
  lineWidth?: number;
  radius?: number;
  shape?: "rect" | "roundRect" | "ellipse" | "line" | "rightArrow" | "chevron" | "triangle";
  assetPath?: string;
  assetId?: string;
  fit?: "contain" | "cover";
  chart?: {
    type: ChartSpec["type"];
    labels: string[];
    series: { name: string; values: number[] }[];
    colors: string[];
  };
  table?: {
    rows: string[][];
    header: boolean;
    colW: number[];
    headerColor?: string;
    headerText?: string;
    highlight?: { row?: number; column?: number };
  };
  preferredFontSize?: number;
  overflow?: boolean;
}

export interface SlideIR {
  id: string;
  index: number;
  layout: string;
  requestedLayout: string;
  variant?: string;
  notes?: string;
  background: string;
  elements: IrElement[];
}

export interface DeckIR {
  schema_version: typeof SCHEMA_VERSION;
  title: string;
  author?: string;
  width: number;
  height: number;
  theme: string;
  slides: SlideIR[];
}

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  code: string;
  path: string;
  message: string;
  severity: Severity;
  suggestion?: string;
}

export interface Repair {
  code: string;
  path: string;
  message: string;
}

export interface CompileDiagnostics {
  schema_valid: boolean;
  compile_success: boolean;
  slide_count: number;
  element_count: number;
  out_of_bounds_elements: number;
  text_overflow_count: number;
  unintended_overlap_count: number;
  missing_assets: number;
  rasterized_slide_count: number;
  min_font_size: number | null;
  average_font_size: number | null;
  auto_layout_corrections: number;
  warnings: Diagnostic[];
  errors: Diagnostic[];
  repairs: Repair[];
  unsupported: Diagnostic[];
  timing_ms: {
    validation: number;
    layout: number;
    pptx_generation: number;
    total: number;
  };
  pptx_bytes?: number;
  preview_note?: string;
}

export interface CompileResult {
  valid: boolean;
  spec?: DeckSpec;
  ir?: DeckIR;
  pptx?: Buffer;
  pptxPath?: string;
  previewHtml?: string[];
  diagnostics: CompileDiagnostics;
}

export interface CompileOptions {
  assetRoot?: string;
  /** Reject repaired input. Defaults to false. */
  strict?: boolean;
  /** Apply alias and default repairs. Defaults to true. */
  repair?: boolean;
  /** Recorded for RL reproducibility. Layout is deterministic either way. */
  seed?: number;
  outputPath?: string;
  writePreviewHtml?: boolean;
}
