import { box, fromNormalized, splitColumn, splitRow } from "../geometry.js";
import { fitText, joinPoints } from "../text.js";
import type { ThemeTokens } from "../themes.js";
import type {
  Box,
  ChartSpec,
  DatasetSpec,
  DeckIR,
  Diagnostic,
  IrElement,
  SlideIR,
  SlideSpec,
} from "../types.js";
import type { ResolvedAsset } from "../assets.js";

export interface LayoutEnv {
  slideW: number;
  slideH: number;
  theme: ThemeTokens;
  margin: number;
  gutter: number;
  pad: number;
  assets: Map<string, ResolvedAsset>;
  datasets: Record<string, DatasetSpec>;
  content: Record<string, { text?: string; value?: string; points?: string[]; heading?: string }>;
  diagnostics: Diagnostic[];
  path: string;
  elements: IrElement[];
  seq: number;
}

export function layoutDeck(
  slides: SlideSpec[],
  envBase: Omit<LayoutEnv, "elements" | "seq" | "path" | "diagnostics"> & { diagnostics: Diagnostic[] },
): SlideIR[] {
  return slides.map((slide, index) => {
    const env: LayoutEnv = {
      ...envBase,
      path: `slides[${index}]`,
      elements: [],
      seq: 0,
    };
    const prepared = applyContentRef(slide, env);
    background(env);
    const layout = String(prepared.layout);
    const variant = prepared.variant;
    switch (layout) {
      case "title":
        layoutTitle(prepared, env);
        break;
      case "section":
        layoutSection(prepared, env);
        break;
      case "agenda":
        layoutAgenda(prepared, env);
        break;
      case "quote":
        layoutQuote(prepared, env);
        break;
      case "closing":
        layoutClosing(prepared, env);
        break;
      case "comparison":
      case "before_after":
      case "problem_solution":
        layoutComparison(prepared, env);
        break;
      case "pros_cons":
        layoutProsCons(prepared, env);
        break;
      case "swot":
        layoutSwot(prepared, env);
        break;
      case "matrix":
        layoutMatrix(prepared, env);
        break;
      case "cards":
      case "stat":
      case "callouts":
        layoutCards(prepared, env);
        break;
      case "process":
      case "timeline":
      case "roadmap":
      case "funnel":
        layoutProcess(prepared, env);
        break;
      case "diagram":
        layoutDiagram(prepared, env);
        break;
      case "chart":
      case "chart_comparison":
        layoutChart(prepared, env);
        break;
      case "table":
        layoutTable(prepared, env);
        break;
      case "image_text":
      case "image_grid":
        layoutImage(prepared, env);
        break;
      case "freeform":
        layoutFreeform(prepared, env);
        break;
      case "definition":
      case "faq":
      case "executive_summary":
      case "takeaways":
      case "bullets":
      case "numbered":
      case "columns":
      case "body":
      default:
        layoutText(prepared, env);
        break;
    }
    if (layout !== "title") footer(env, index + 1, slides.length);
    return {
      id: prepared.id || `s${index + 1}`,
      index,
      layout,
      requestedLayout: String(slide.layout),
      variant,
      notes: prepared.notes,
      background: env.theme.background,
      elements: env.elements,
    };
  });
}

function applyContentRef(slide: SlideSpec, env: LayoutEnv): SlideSpec {
  if (!slide.content_ref) return slide;
  const block = env.content[slide.content_ref];
  if (!block) {
    env.diagnostics.push({
      code: "MISSING_CONTENT_REF",
      path: `${env.path}.content_ref`,
      message: `Unknown content reference ${slide.content_ref}`,
      severity: "error",
    });
    return slide;
  }
  const next = { ...slide };
  if (!next.title && block.heading) next.title = block.heading;
  if (!next.body && block.text) next.body = block.text;
  if (!next.points && block.points) next.points = block.points;
  if (!next.message && block.text) next.message = block.text;
  if ((next.layout === "stat" || next.variant === "large_number") && block.value) {
    next.cards = next.cards?.length
      ? next.cards.map((card, index) => (index === 0 && !card.value ? { ...card, value: block.value } : card))
      : [{ heading: next.title, value: block.value, body: block.text }];
  }
  return next;
}

function background(env: LayoutEnv): void {
  shape(env, box(0, 0, env.slideW, env.slideH), { fill: env.theme.background, z: 0, allowOverlap: true });
}

function footer(env: LayoutEnv, page: number, total: number): void {
  text(env, String(page), box(env.slideW - env.margin - 0.6, env.slideH - 0.32, 0.5, 0.22), {
    role: "caption",
    align: "right",
    color: env.theme.textMuted,
    allowOverlap: true,
    z: 5,
  });
  void total;
}

function contentFrame(env: LayoutEnv, title?: string): Box {
  const top = env.margin;
  if (title) {
    text(env, title, box(env.margin, top, env.slideW - env.margin * 2, 0.58), { role: "title" });
    shape(env, box(env.margin, top + 0.62, 1.4, 0.045), { fill: env.theme.accent, z: 2, allowOverlap: true });
    return box(env.margin, top + 0.85, env.slideW - env.margin * 2, env.slideH - top - 0.85 - 0.38);
  }
  return box(env.margin, top, env.slideW - env.margin * 2, env.slideH - top - 0.38);
}

function layoutTitle(slide: SlideSpec, env: LayoutEnv): void {
  const variant = slide.variant ?? "hero";
  const frame = box(0, 0, env.slideW, env.slideH);
  if (variant === "gradient" || variant === "hero" || variant === "branded") {
    shape(env, frame, {
      fill: env.theme.accent,
      gradient: { colors: env.theme.gradient ?? [env.theme.accent, env.theme.accentSecondary], angle: 120 },
      z: 0,
      allowOverlap: true,
    });
  }
  if (variant === "split" || variant === "image_overlay") {
    const media = box(env.slideW * 0.52, 0, env.slideW * 0.48, env.slideH);
    if (slide.asset_id && env.assets.get(slide.asset_id)) {
      image(env, env.assets.get(slide.asset_id)!.path, media, slide.fit ?? "cover", slide.asset_id);
    } else {
      shape(env, media, { fill: env.theme.accent, z: 1 });
    }
  }
  if (variant === "editorial" || variant === "minimal" || variant === "left") {
    shape(env, box(env.margin, 0.9, 0.08, 1.4), { fill: env.theme.accent, z: 2 });
  }
  const onDark = variant === "gradient" || variant === "hero" || variant === "branded";
  const color = onDark ? env.theme.onAccent : env.theme.text;
  const muted = onDark ? env.theme.onAccent : env.theme.textSecondary;
  const left = variant === "centered" ? env.slideW * 0.16 : env.margin + 0.2;
  const width = variant === "split" || variant === "image_overlay" ? env.slideW * 0.42 : env.slideW - left - env.margin;
  const titleY = variant === "minimal" || variant === "editorial" ? 2.1 : 2.35;
  if (slide.kicker) {
    text(env, slide.kicker.toUpperCase(), box(left, titleY - 0.5, width, 0.32), { role: "caption", color: onDark ? env.theme.onAccent : env.theme.accent });
  }
  text(env, slide.title || slide.message || "", box(left, titleY, width, 1.5), {
    role: "hero",
    color,
    align: variant === "centered" ? "center" : "left",
  });
  if (slide.subtitle || slide.body) {
    text(env, slide.subtitle || slide.body || "", box(left, titleY + 1.6, width, 1.1), {
      role: "subtitle",
      color: muted,
      align: variant === "centered" ? "center" : "left",
    });
  }
}

function layoutSection(slide: SlideSpec, env: LayoutEnv): void {
  shape(env, box(0, 0, 0.18, env.slideH), { fill: env.theme.accent, z: 1 });
  text(env, slide.kicker || "Section", box(env.margin + 0.2, 2.3, 8, 0.35), { role: "caption", color: env.theme.accent });
  text(env, slide.title || "", box(env.margin + 0.2, 2.75, env.slideW - 1.5, 1.4), { role: "hero" });
  if (slide.subtitle || slide.body) {
    text(env, slide.subtitle || slide.body || "", box(env.margin + 0.2, 4.3, 8, 0.8), { role: "subtitle", color: env.theme.textSecondary });
  }
}

function layoutAgenda(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title || "Agenda");
  const items: { label: string; detail?: string }[] = slide.items ?? (slide.points ?? []).map((label) => ({ label }));
  const rows = splitColumn(frame, Math.max(items.length, 1), 0.1);
  items.forEach((item, index) => {
    const row = rows[index];
    if (!row) return;
    shape(env, box(row.x, row.y, 0.48, row.h), { fill: env.theme.accent, radius: env.theme.radius, z: 2 });
    text(env, String(index + 1).padStart(2, "0"), box(row.x, row.y, 0.48, row.h), {
      role: "heading",
      color: env.theme.onAccent,
      align: "center",
      valign: "middle",
    });
    text(env, item.label, box(row.x + 0.65, row.y, row.w - 0.7, row.h * 0.55), { role: "heading", valign: "middle" });
    if (item.detail) text(env, item.detail, box(row.x + 0.65, row.y + row.h * 0.45, row.w - 0.7, row.h * 0.5), { role: "caption" });
  });
}

function layoutText(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title);
  const layout = String(slide.layout);
  if (layout === "definition") {
    text(env, slide.term || slide.title || "", box(frame.x, frame.y, frame.w, 0.7), { role: "hero" });
    shape(env, box(frame.x, frame.y + 0.85, frame.w, frame.h - 0.9), { fill: env.theme.surface, lineColor: env.theme.border, radius: env.theme.radius, z: 1 });
    text(env, slide.definition || slide.body || "", insetBox(box(frame.x, frame.y + 0.85, frame.w, frame.h - 0.9), env.pad), { role: "body" });
    return;
  }
  if (layout === "faq") {
    const items = slide.items ?? [];
    const rows = splitColumn(frame, Math.max(items.length, 1), env.gutter);
    items.forEach((item, index) => {
      const row = rows[index];
      if (!row) return;
      card(env, row);
      text(env, item.label, insetBox(box(row.x, row.y, row.w, row.h * 0.4), env.pad), { role: "heading" });
      text(env, item.detail || "", insetBox(box(row.x, row.y + row.h * 0.38, row.w, row.h * 0.62), env.pad), { role: "body" });
    });
    return;
  }
  if (layout === "columns") {
    const count = slide.variant === "three" ? 3 : 2;
    const cols = splitRow(frame, count, env.gutter);
    const groups = slide.cards?.length
      ? slide.cards.map((item) => [item.heading, ...(item.points ?? []), item.body].filter(Boolean).join("\n"))
      : splitPoints(slide.points ?? slide.body?.split("\n") ?? [], count);
    cols.forEach((col, index) => {
      card(env, col);
      text(env, groups[index] || "", insetBox(col, env.pad), { role: "body" });
    });
    return;
  }
  const numbered = layout === "numbered";
  const points = slide.points ?? [];
  if (points.length && layout !== "body" && layout !== "executive_summary") {
    const rows = splitColumn(frame, points.length, 0.08);
    points.forEach((point, index) => {
      const row = rows[index];
      if (!row) return;
      const marker = numbered || layout === "takeaways" ? `${index + 1}` : "•";
      text(env, marker, box(row.x, row.y, 0.36, Math.min(row.h, 0.42)), { role: "body", color: env.theme.accent, valign: "top" });
      text(env, point, box(row.x + 0.42, row.y, row.w - 0.42, row.h), { role: "body", valign: "top" });
    });
    return;
  }
  text(env, slide.body || slide.message || joinPoints(points), frame, { role: "body" });
}

function layoutQuote(slide: SlideSpec, env: LayoutEnv): void {
  shape(env, box(env.margin, 1.5, 0.18, 3.6), { fill: env.theme.accent, z: 2 });
  text(env, "“", box(env.margin + 0.4, 1.2, 1.2, 0.9), { role: "hero", color: env.theme.accent });
  text(env, slide.message || slide.body || slide.title || "", box(env.margin + 0.55, 2.2, env.slideW - env.margin * 2 - 0.8, 2.6), { role: "subtitle" });
  if (slide.attribution) {
    text(env, slide.attribution, box(env.margin + 0.55, 5.1, 8, 0.4), { role: "caption", color: env.theme.accent });
  }
}

function layoutClosing(slide: SlideSpec, env: LayoutEnv): void {
  const variant = slide.variant ?? "takeaway";
  shape(env, box(0, env.slideH - 0.18, env.slideW, 0.18), { fill: env.theme.accent, z: 2, allowOverlap: true });
  if (variant === "thanks" || variant === "qa") {
    text(env, slide.title || (variant === "qa" ? "Questions" : "Thank you"), box(env.margin, 2.4, env.slideW - env.margin * 2, 1.2), {
      role: "hero",
      align: "center",
    });
    if (slide.message || slide.subtitle) {
      text(env, slide.message || slide.subtitle || "", box(env.margin, 3.8, env.slideW - env.margin * 2, 0.8), { role: "subtitle", align: "center", color: env.theme.textSecondary });
    }
  } else if (variant === "contact") {
    text(env, slide.title || "Contact", box(env.margin, env.margin, 8, 0.7), { role: "title" });
    const people = slide.contact ?? [];
    const rows = splitColumn(box(env.margin, 1.8, env.slideW - env.margin * 2, 4.5), Math.max(people.length, 1), env.gutter);
    people.forEach((person, index) => {
      const row = rows[index];
      if (!row) return;
      card(env, row);
      text(env, [person.name, person.detail].filter(Boolean).join("\n"), insetBox(row, env.pad), { role: "body" });
    });
  } else if (variant === "references") {
    const frame = contentFrame(env, slide.title || "References");
    text(env, (slide.references ?? slide.points ?? []).map((item, index) => `${index + 1}. ${item}`).join("\n"), frame, { role: "body" });
  } else {
    text(env, slide.kicker || "Takeaway", box(env.margin, 1.8, 6, 0.35), { role: "caption", color: env.theme.accent });
    const title = slide.title || "";
    text(env, title, box(env.margin, 2.2, env.slideW - env.margin * 2, 1), { role: "title" });
    const message = (slide.message || slide.body || "").trim();
    const duplicate = message.toLowerCase() === title.trim().toLowerCase();
    let cursor = 3.4;
    if (message && !duplicate) {
      text(env, message, box(env.margin, cursor, env.slideW * 0.75, 0.8), { role: "subtitle" });
      cursor += 0.9;
    }
    const points = slide.points ?? [];
    if (points.length) {
      const rows = splitColumn(box(env.margin, cursor, env.slideW - env.margin * 2, env.slideH - cursor - 0.4), points.length, 0.08);
      points.forEach((point, index) => {
        const row = rows[index];
        if (!row) return;
        text(env, "•", box(row.x, row.y, 0.36, Math.min(row.h, 0.42)), { role: "body", color: env.theme.accent, valign: "top" });
        text(env, point, box(row.x + 0.42, row.y, row.w - 0.42, row.h), { role: "body", valign: "top" });
      });
    }
  }
}

function layoutComparison(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title);
  const layout = String(slide.layout);
  const left = slide.left ?? slide.before ?? slide.problem ?? { heading: "Before", points: [] };
  const right = slide.right ?? slide.after ?? slide.solution ?? { heading: "After", points: [] };
  const middle = slide.center;
  const sides = middle ? [left, middle, right] : [left, right];
  const cols = splitRow(frame, sides.length, env.gutter);
  const emphasis = slide.emphasis;
  sides.forEach((side, index) => {
    const col = cols[index]!;
    const key = index === 0 ? "left" : index === sides.length - 1 ? "right" : "center";
    const hot = emphasis === key;
    card(env, col, hot);
    text(env, side.heading || "", insetBox(box(col.x, col.y, col.w, 0.7), env.pad), {
      role: "heading",
      color: hot ? env.theme.accent : env.theme.text,
    });
    text(env, side.body || joinPoints(side.points), insetBox(box(col.x, col.y + 0.75, col.w, col.h - 0.75), env.pad), { role: "body" });
  });
  void layout;
}

function layoutProsCons(slide: SlideSpec, env: LayoutEnv): void {
  layoutComparison({
    ...slide,
    layout: "comparison",
    left: { heading: "Pros", points: slide.pros },
    right: { heading: "Cons", points: slide.cons },
  }, env);
}

function layoutSwot(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title || "SWOT");
  const cells = [
    ["Strengths", slide.strengths, env.theme.success],
    ["Weaknesses", slide.weaknesses, env.theme.danger],
    ["Opportunities", slide.opportunities, env.theme.accent],
    ["Threats", slide.threats, env.theme.warning],
  ] as const;
  const cols = splitRow(frame, 2, env.gutter);
  cols.forEach((col, colIndex) => {
    const rows = splitColumn(col, 2, env.gutter);
    rows.forEach((row, rowIndex) => {
      const cell = cells[colIndex * 2 + rowIndex]!;
      card(env, row);
      shape(env, box(row.x, row.y, 0.1, row.h), { fill: cell[2], z: 3 });
      text(env, cell[0], insetBox(box(row.x + 0.1, row.y, row.w - 0.1, 0.5), env.pad), { role: "heading" });
      text(env, joinPoints(cell[1]), insetBox(box(row.x + 0.1, row.y + 0.5, row.w - 0.1, row.h - 0.5), env.pad), { role: "body" });
    });
  });
}

function layoutMatrix(slide: SlideSpec, env: LayoutEnv): void {
  layoutTable({ ...slide, layout: "table", title: slide.title || "Comparison" }, env);
}

function layoutCards(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title);
  const cards = slide.cards ?? [];
  const columns = slide.variant === "two" || cards.length === 2 ? 2 : slide.variant === "four" || cards.length === 4 ? 2 : Math.min(3, Math.max(cards.length, 1));
  const rows = Math.ceil(cards.length / columns);
  const rowFrames = splitColumn(frame, rows, env.gutter);
  cards.forEach((item, index) => {
    const row = rowFrames[Math.floor(index / columns)];
    if (!row) return;
    const rowCards = cards.slice(Math.floor(index / columns) * columns, Math.floor(index / columns) * columns + columns);
    const colFrames = splitRow(row, rowCards.length, env.gutter);
    const col = colFrames[index % columns];
    if (!col) return;
    const emphasized = slide.emphasis === "left" && index === 0;
    card(env, col, emphasized);
    let cursor = col.y + env.pad;
    if (item.value) {
      text(env, item.value, box(col.x + env.pad, cursor, col.w - env.pad * 2, Math.min(1.1, col.h * 0.38)), { role: "stat", color: env.theme.accent });
      cursor += Math.min(1.1, col.h * 0.38);
    }
    const rest = [item.heading, item.body || joinPoints(item.points)].filter(Boolean).join("\n");
    if (rest) text(env, rest, box(col.x + env.pad, cursor, col.w - env.pad * 2, Math.max(0.4, col.y + col.h - cursor - env.pad)), { role: "body" });
  });
}

function layoutProcess(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title);
  const steps = slide.steps ?? [];
  const vertical = slide.variant === "vertical" || slide.layout === "timeline" && slide.direction !== "horizontal";
  const funnel = slide.layout === "funnel";
  if (funnel) {
    steps.forEach((step, index) => {
      const insetX = index * 0.45;
      const row = box(frame.x + insetX, frame.y + index * (frame.h / steps.length), frame.w - insetX * 2, frame.h / steps.length - 0.08);
      shape(env, row, { fill: index === 0 ? env.theme.accent : env.theme.surface, lineColor: env.theme.border, radius: env.theme.radius, z: 2 });
      text(env, `${step.label}${step.detail ? ` — ${step.detail}` : ""}`, insetBox(row, 0.1), {
        role: "body",
        align: "center",
        color: index === 0 ? env.theme.onAccent : env.theme.text,
        valign: "middle",
      });
    });
    env.diagnostics.push({
      code: "APPROXIMATE_SHAPE",
      path: env.path,
      message: "Funnel stages use centered bars. Native trapezoid funnels are not claimed.",
      severity: "info",
    });
    return;
  }
  const slots = vertical ? splitColumn(frame, steps.length, 0.12) : splitRow(frame, steps.length, 0.28);
  steps.forEach((step, index) => {
    const slot = slots[index];
    if (!slot) return;
    card(env, slot);
    shape(env, box(slot.x + env.pad, slot.y + env.pad, 0.42, 0.42), { fill: env.theme.accent, shape: "ellipse", z: 3 });
    text(env, String(index + 1), box(slot.x + env.pad, slot.y + env.pad, 0.42, 0.42), {
      role: "heading",
      color: env.theme.onAccent,
      align: "center",
      valign: "middle",
    });
    const textX = vertical ? slot.x + env.pad + 0.55 : slot.x + env.pad;
    const textY = vertical ? slot.y + env.pad : slot.y + env.pad + 0.55;
    text(env, step.label, box(textX, textY, slot.w - env.pad * 2 - (vertical ? 0.55 : 0), 0.4), { role: "heading" });
    if (step.detail) {
      text(env, step.detail, box(textX, textY + 0.4, slot.w - env.pad * 2 - (vertical ? 0.55 : 0), slot.h - (textY - slot.y) - 0.5), { role: "body" });
    }
    if (!vertical && index < steps.length - 1) {
      const next = slots[index + 1]!;
      shape(env, box(slot.x + slot.w + 0.02, slot.y + slot.h / 2 - 0.06, Math.max(0.08, next.x - (slot.x + slot.w) - 0.04), 0.08), {
        fill: env.theme.accent,
        shape: "rightArrow",
        z: 3,
        allowOverlap: true,
      });
    }
  });
}

function layoutDiagram(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title);
  const nodes = slide.nodes ?? [];
  const variant = slide.variant ?? "flow";
  if (variant === "hub") {
    const center = nodes[0];
    const rest = nodes.slice(1);
    const c = box(frame.x + frame.w / 2 - 1.1, frame.y + frame.h / 2 - 0.55, 2.2, 1.1);
    if (center) nodeBox(env, c, center.label, true);
    rest.forEach((node, index) => {
      const angle = (Math.PI * 2 * index) / Math.max(rest.length, 1) - Math.PI / 2;
      const nx = frame.x + frame.w / 2 + Math.cos(angle) * frame.w * 0.36 - 0.9;
      const ny = frame.y + frame.h / 2 + Math.sin(angle) * frame.h * 0.34 - 0.4;
      const leaf = box(nx, ny, 1.8, 0.8);
      nodeBox(env, leaf, node.label, false);
      connector(env, c, leaf);
    });
    return;
  }
  if (variant === "layers" || variant === "pyramid") {
    nodes.forEach((node, index) => {
      const shrink = variant === "pyramid" ? index * 0.6 : 0;
      const row = box(
        frame.x + shrink,
        frame.y + (index * frame.h) / nodes.length,
        frame.w - shrink * 2,
        frame.h / nodes.length - 0.08,
      );
      nodeBox(env, row, node.label, index === 0);
    });
    return;
  }
  if (variant === "venn") {
    const count = Math.min(nodes.length, 3);
    if (nodes.length > 3) {
      env.diagnostics.push({
        code: "DIAGRAM_LIMIT",
        path: env.path,
        message: "Venn variant draws at most 3 circles. Extra nodes are not placed.",
        severity: "error",
      });
    }
    const positions = [
      box(frame.x + 0.4, frame.y + 0.8, 3.4, 3.4),
      box(frame.x + 2.6, frame.y + 0.8, 3.4, 3.4),
      box(frame.x + 1.5, frame.y + 2.2, 3.4, 3.4),
    ];
    nodes.slice(0, count).forEach((node, index) => {
      shape(env, positions[index]!, { shape: "ellipse", fill: env.theme.accent, fillTransparency: 55, lineColor: env.theme.accent, z: 2, allowOverlap: true });
      text(env, node.label, positions[index]!, { role: "heading", align: "center", valign: "middle", allowOverlap: true });
    });
    return;
  }
  const vertical = variant === "hierarchy" ? false : slide.direction === "vertical";
  const slots = vertical ? splitColumn(frame, nodes.length, 0.2) : splitRow(frame, nodes.length, 0.35);
  if (variant === "hierarchy" && nodes.length > 1) {
    const root = box(frame.x + frame.w / 2 - 1.3, frame.y, 2.6, 0.9);
    nodeBox(env, root, nodes[0]!.label, true);
    const children = splitRow(box(frame.x, frame.y + 1.6, frame.w, 1.2), nodes.length - 1, env.gutter);
    nodes.slice(1).forEach((node, index) => {
      const child = children[index];
      if (!child) return;
      nodeBox(env, child, node.label, false);
      connector(env, root, child);
    });
    return;
  }
  nodes.forEach((node, index) => {
    const slot = slots[index];
    if (!slot) return;
    nodeBox(env, slot, node.label, node.role === "root" || index === 0);
    if (index < nodes.length - 1 && slots[index + 1]) connector(env, slot, slots[index + 1]!);
  });
}

function layoutChart(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title);
  const charts = slide.charts ?? (slide.chart ? [slide.chart] : []);
  const insight = charts.map((chart) => chart.insight).find(Boolean) || slide.body;
  const chartFrame = insight ? box(frame.x, frame.y, frame.w, frame.h - 0.7) : frame;
  const slots = splitRow(chartFrame, Math.max(charts.length, 1), env.gutter);
  charts.forEach((chart, index) => {
    const built = buildChart(chart, env);
    if (!built) return;
    const slot = slots[index] ?? chartFrame;
    env.elements.push({
      id: nextId(env, "chart"),
      kind: "chart",
      box: slot,
      z: 2,
      chart: built,
    });
  });
  if (insight) text(env, insight, box(frame.x, frame.y + frame.h - 0.6, frame.w, 0.55), { role: "caption" });
}

function layoutTable(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title);
  const built = tableData(slide, env);
  if (!built) return;
  const footnote = slide.footnote;
  const tableBox = footnote ? box(frame.x, frame.y, frame.w, frame.h - 0.4) : frame;
  env.elements.push({
    id: nextId(env, "table"),
    kind: "table",
    box: tableBox,
    z: 2,
    table: {
      rows: built,
      header: true,
      colW: built[0] ? splitWidths(tableBox.w, built[0].length) : [],
      headerColor: env.theme.accent,
      headerText: env.theme.onAccent,
      highlight: slide.highlight,
    },
  });
  if (footnote) text(env, footnote, box(frame.x, frame.y + frame.h - 0.32, frame.w, 0.3), { role: "caption" });
  if (built.length - 1 > 8 || (built[0]?.length ?? 0) > 6) {
    env.diagnostics.push({
      code: "TABLE_OVERFLOW",
      path: env.path,
      message: "Table exceeds the readable v1 size. Content is preserved and flagged.",
      severity: "warning",
    });
  }
}

function layoutImage(slide: SlideSpec, env: LayoutEnv): void {
  const frame = contentFrame(env, slide.title);
  const ids = slide.asset_ids?.length ? slide.asset_ids : slide.asset_id ? [slide.asset_id] : [];
  if (slide.layout === "image_grid" || ids.length > 1) {
    const slots = splitRow(frame, ids.length, env.gutter);
    ids.forEach((id, index) => placeImage(env, id, slots[index] ?? frame, slide.fit ?? "cover"));
    return;
  }
  const left = slide.variant === "image_right" ? false : true;
  const slots = splitRow(frame, 2, env.gutter);
  const imageSlot = left ? slots[0]! : slots[1]!;
  const textSlot = left ? slots[1]! : slots[0]!;
  placeImage(env, ids[0] || "", imageSlot, slide.fit ?? "cover");
  text(env, slide.body || joinPoints(slide.points) || slide.caption || "", textSlot, { role: "body" });
}

function layoutFreeform(slide: SlideSpec, env: LayoutEnv): void {
  if (slide.title) {
    text(env, slide.title, box(env.margin, 0.25, env.slideW - env.margin * 2, 0.4), { role: "caption", color: env.theme.textMuted });
  }
  for (const element of slide.elements ?? []) {
    const frame = fromNormalized(element.box, env.slideW, env.slideH);
    if (element.type === "text") {
      text(env, element.text || "", frame, { role: element.style === "title" ? "title" : element.style === "stat" ? "stat" : element.style === "caption" ? "caption" : "body" });
    } else if (element.type === "image" && element.asset_id) {
      placeImage(env, element.asset_id, frame, "contain");
    } else {
      const fill = element.fill && /^#?[0-9a-fA-F]{6}$/.test(element.fill)
        ? element.fill.replace("#", "").toUpperCase()
        : element.fill === "surface" || !element.fill
          ? env.theme.surface
          : env.theme.accent;
      shape(env, frame, {
        fill,
        shape: element.shape === "ellipse" ? "ellipse" : element.shape === "line" ? "line" : element.shape === "arrow" ? "rightArrow" : element.shape === "rect" ? "rect" : "roundRect",
        lineColor: env.theme.border,
        radius: env.theme.radius,
        z: 2,
      });
      if (element.text) text(env, element.text, insetBox(frame, 0.08), { role: "body", align: "center", valign: "middle" });
    }
  }
}

function buildChart(chart: ChartSpec, env: LayoutEnv): IrElement["chart"] | undefined {
  const dataset = env.datasets[chart.data_ref];
  if (!dataset) {
    env.diagnostics.push({
      code: "MISSING_DATASET",
      path: `${env.path}.chart.data_ref`,
      message: `Unknown dataset ${chart.data_ref}`,
      severity: "error",
    });
    return undefined;
  }
  const xIndex = dataset.columns.indexOf(chart.x);
  if (xIndex < 0) {
    env.diagnostics.push({ code: "MISSING_COLUMN", path: `${env.path}.chart.x`, message: `Column ${chart.x} is not in ${chart.data_ref}`, severity: "error" });
    return undefined;
  }
  const labels = dataset.rows.map((row) => String(row[xIndex] ?? ""));
  const series = chart.y.map((name) => {
    const yIndex = dataset.columns.indexOf(name);
    if (yIndex < 0) {
      env.diagnostics.push({ code: "MISSING_COLUMN", path: `${env.path}.chart.y`, message: `Column ${name} is not in ${chart.data_ref}`, severity: "error" });
      return undefined;
    }
    const values = dataset.rows.map((row) => {
      const raw = row[yIndex];
      const value = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(value)) {
        env.diagnostics.push({ code: "INVALID_CHART_VALUE", path: `${env.path}.chart`, message: `Non-numeric chart value in ${name}`, severity: "error" });
        return Number.NaN;
      }
      return value;
    });
    return { name, values };
  });
  if (series.some((item) => !item || item.values.some((value) => !Number.isFinite(value)))) return undefined;
  return { type: chart.type, labels, series: series as { name: string; values: number[] }[], colors: env.theme.chart };
}

function tableData(slide: SlideSpec, env: LayoutEnv): string[][] | undefined {
  if (slide.data_ref) {
    const dataset = env.datasets[slide.data_ref];
    if (!dataset) {
      env.diagnostics.push({ code: "MISSING_DATASET", path: `${env.path}.data_ref`, message: `Unknown dataset ${slide.data_ref}`, severity: "error" });
      return undefined;
    }
    return [dataset.columns, ...dataset.rows.map((row) => row.map((cell) => String(cell)))];
  }
  if (!slide.columns || !slide.rows) return undefined;
  return [slide.columns, ...slide.rows.map((row) => row.map((cell) => String(cell)))];
}

function placeImage(env: LayoutEnv, id: string, frame: Box, fit: "contain" | "cover"): void {
  const asset = env.assets.get(id);
  if (!asset) return;
  shape(env, frame, { fill: env.theme.surfaceAlt, z: 1 });
  image(env, asset.path, frame, fit, id);
}

function nodeBox(env: LayoutEnv, frame: Box, label: string, primary: boolean): void {
  shape(env, frame, {
    fill: primary ? env.theme.accent : env.theme.surface,
    lineColor: primary ? env.theme.accent : env.theme.border,
    radius: env.theme.radius,
    z: 2,
  });
  text(env, label, insetBox(frame, 0.08), {
    role: "heading",
    align: "center",
    valign: "middle",
    color: primary ? env.theme.onAccent : env.theme.text,
  });
}

function connector(env: LayoutEnv, from: Box, to: Box): void {
  const x1 = from.x + from.w / 2;
  const y1 = from.y + from.h / 2;
  const x2 = to.x + to.w / 2;
  const y2 = to.y + to.h / 2;
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  shape(env, box(left, top, Math.max(Math.abs(x2 - x1), 0.04), Math.max(Math.abs(y2 - y1), 0.04)), {
    shape: "line",
    lineColor: env.theme.accent,
    lineWidth: 1.5,
    fill: env.theme.accent,
    z: 1,
    allowOverlap: true,
  });
}

function card(env: LayoutEnv, frame: Box, emphasized = false): void {
  shape(env, frame, {
    fill: emphasized ? env.theme.surfaceAlt : env.theme.surface,
    lineColor: emphasized ? env.theme.accent : env.theme.border,
    lineWidth: emphasized ? 1.75 : 1,
    radius: env.theme.radius,
    z: 1,
  });
}

function shape(env: LayoutEnv, frame: Box, opts: Partial<IrElement> & { fill?: string }): void {
  env.elements.push({
    id: nextId(env, "shape"),
    kind: "shape",
    box: frame,
    z: opts.z ?? 1,
    allowOverlap: opts.allowOverlap,
    shape: opts.shape ?? "rect",
    fill: opts.fill,
    gradient: opts.gradient,
    fillTransparency: opts.fillTransparency,
    lineColor: opts.lineColor,
    lineWidth: opts.lineWidth,
    radius: opts.radius,
  });
}

function image(env: LayoutEnv, assetPath: string, frame: Box, fit: "contain" | "cover", assetId: string): void {
  env.elements.push({
    id: nextId(env, "image"),
    kind: "image",
    box: frame,
    z: 2,
    assetPath,
    assetId,
    fit,
  });
}

const LAYOUT_TOKENS = new Set([
  "image_left", "image_right", "centered", "two_column", "title", "bullets", "cards", "columns",
  "comparison", "closing", "quote", "stat", "hero", "minimal", "editorial", "gradient", "split",
  "image_overlay", "branded", "left", "takeaway",
]);

function stripLayoutTokens(value: string): string {
  return value
    .replace(/[\s]*[\[(]([A-Za-z][A-Za-z0-9_]*)[\])]/g, (match, token: string) => LAYOUT_TOKENS.has(token.toLowerCase()) ? "" : match)
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function text(env: LayoutEnv, value: string, frame: Box, opts: {
  role: "hero" | "title" | "subtitle" | "heading" | "body" | "caption" | "stat";
  color?: string;
  align?: "left" | "center" | "right";
  valign?: "top" | "middle" | "bottom";
  allowOverlap?: boolean;
  z?: number;
}): void {
  const preferred = { hero: 40, title: 28, subtitle: 18, heading: 16, body: 15, caption: 12, stat: 32 }[opts.role];
  const minimum = { hero: 26, title: 18, subtitle: 13, heading: 12, body: 11, caption: 10, stat: 20 }[opts.role];
  const face = opts.role === "hero" || opts.role === "title" ? env.theme.display : opts.role === "stat" ? env.theme.display : env.theme.body;
  const shown = stripLayoutTokens(value);
  const fit = fitText(shown, Math.max(frame.w, 0.2), Math.max(frame.h, 0.2), preferred, minimum);
  if (fit.overflow) {
    env.diagnostics.push({
      code: "TEXT_OVERFLOW",
      path: env.path,
      message: `Text does not fit at the minimum ${opts.role} size. The text is kept.`,
      severity: "warning",
    });
  } else if (fit.reduced) {
    env.diagnostics.push({
      code: "FONT_REDUCED",
      path: env.path,
      message: `${opts.role} font reduced from ${preferred}pt to ${fit.fontSize}pt`,
      severity: "info",
    });
  }
  env.elements.push({
    id: nextId(env, "text"),
    kind: "text",
    box: frame,
    z: opts.z ?? 4,
    allowOverlap: opts.allowOverlap,
    text: shown,
    role: opts.role,
    paragraphs: fit.lines,
    fontFace: face,
    fontSize: fit.fontSize,
    preferredFontSize: preferred,
    bold: opts.role === "hero" || opts.role === "title" || opts.role === "heading" || opts.role === "stat",
    color: opts.color ?? env.theme.text,
    align: opts.align ?? "left",
    valign: opts.valign ?? "top",
    overflow: fit.overflow,
  });
}

function insetBox(frame: Box, pad: number): Box {
  return box(frame.x + pad, frame.y + pad, Math.max(0.1, frame.w - pad * 2), Math.max(0.1, frame.h - pad * 2));
}

function splitPoints(points: string[], count: number): string[] {
  const size = Math.ceil(points.length / count) || 1;
  return Array.from({ length: count }, (_, index) => points.slice(index * size, (index + 1) * size).join("\n"));
}

function splitWidths(total: number, count: number): number[] {
  const width = total / Math.max(count, 1);
  return Array.from({ length: count }, () => width);
}

function nextId(env: LayoutEnv, kind: string): string {
  env.seq += 1;
  return `${kind}_${env.seq}`;
}

export function deckShell(title: string, theme: string, width: number, height: number, author: string | undefined, slides: SlideIR[]): DeckIR {
  return { schema_version: "1.0.0", title, author, width, height, theme, slides };
}
