import { parse, type HTMLElement } from "node-html-parser";

export interface HtmlAnalysis {
  slide_count: number;
  text_sample: string[];
  colors: string[];
  fonts: string[];
  gradients: string[];
  structures: string[];
  closest_layouts: string[];
  coverage: "supported" | "partial" | "unsupported";
  missing: string[];
  editable_if_compiled: boolean;
  notes: string[];
}

export function analyzeHtml(html: string): HtmlAnalysis {
  const root = parse(html);
  const slides = root.querySelectorAll(".slide");
  const style = root.querySelector("style")?.text ?? "";
  const colors = unique(style.match(/#[0-9a-fA-F]{3,8}/g) ?? []);
  const fonts = unique(style.match(/font-family:[^;}]+/g) ?? []).map((item) => item.replace("font-family:", "").trim());
  const gradients = unique(style.match(/linear-gradient\([^)]+\)/g) ?? []);
  const structures: string[] = [];
  if (root.querySelector("table")) structures.push("table");
  if (root.querySelector("svg, canvas")) structures.push("chart_or_diagram");
  if (root.querySelector("img")) structures.push("image");
  if (/grid|card/i.test(style)) structures.push("cards");
  if (/column|split/i.test(style)) structures.push("columns");
  const text = slides.flatMap((slide) => textOf(slide)).filter(Boolean).slice(0, 12);
  const closest = new Set<string>();
  if (structures.includes("table")) closest.add("table");
  if (structures.includes("cards")) closest.add("cards");
  if (structures.includes("columns")) closest.add("columns");
  if (structures.includes("image")) closest.add("image_text");
  if (structures.includes("chart_or_diagram")) closest.add("chart");
  if (slides.length && closest.size === 0) closest.add("title");
  const missing: string[] = [];
  if (/fonts\.googleapis|fonts\.gstatic/.test(html)) missing.push("remote_web_font");
  if (gradients.length) missing.push("exact_css_gradient");
  if (/backdrop-filter|clip-path|mask-image/.test(style)) missing.push("css_mask_or_filter");
  const coverage = missing.some((item) => item !== "remote_web_font" && item !== "exact_css_gradient")
    ? "partial"
    : closest.size
      ? "partial"
      : "unsupported";
  return {
    slide_count: slides.length || (root.querySelector("body") ? 1 : 0),
    text_sample: text,
    colors,
    fonts,
    gradients,
    structures,
    closest_layouts: [...closest],
    coverage,
    missing,
    editable_if_compiled: !structures.includes("chart_or_diagram"),
    notes: [
      "Computed layout boxes require a browser. This pass reads markup and stylesheet text only.",
      "Remote fonts are reported and are not embedded.",
      "A matching DeckSpec layout is a design analogue, not a pixel-perfect HTML import.",
    ],
  };
}

function textOf(node: HTMLElement): string[] {
  return node.querySelectorAll("h1,h2,h3,p,li").map((element) => element.text.replace(/\s+/g, " ").trim()).filter(Boolean);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
