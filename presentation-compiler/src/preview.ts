import type { DeckIR, IrElement } from "./types.js";

const PX = 96;

/** HTML preview uses the same inch geometry as the PPTX backend. It is not proof of PPTX fidelity. */
export function renderPreviewHtml(ir: DeckIR): string[] {
  return ir.slides.map((slide) => {
    const width = ir.width * PX;
    const height = ir.height * PX;
    const elements = [...slide.elements].sort((a, b) => a.z - b.z).map(renderElement).join("\n");
    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(ir.title)} ${slide.index + 1}</title>
<style>
  html, body { margin: 0; background: #ddd; }
  .slide { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: #${slide.background}; }
  .el { position: absolute; box-sizing: border-box; overflow: hidden; }
</style>
</head>
<body>
<main class="slide" data-layout="${escapeHtml(slide.layout)}" data-variant="${escapeHtml(slide.variant ?? "")}">
${elements}
</main>
</body>
</html>
`;
  });
}

function renderElement(element: IrElement): string {
  const style = [
    `left:${element.box.x * PX}px`,
    `top:${element.box.y * PX}px`,
    `width:${element.box.w * PX}px`,
    `height:${element.box.h * PX}px`,
    `z-index:${element.z}`,
  ];
  if (element.kind === "text") {
    style.push(
      `font-family:${element.fontFace || "Calibri"}, Arial, sans-serif`,
      `font-size:${element.fontSize || 14}px`,
      `font-weight:${element.bold ? 700 : 400}`,
      `color:#${element.color || "111"}`,
      `text-align:${element.align || "left"}`,
      `white-space:pre-wrap`,
    );
    return `<div class="el" style="${style.join(";")}">${escapeHtml(element.text || "")}</div>`;
  }
  if (element.kind === "shape") {
    const radius = element.shape === "ellipse" ? "999px" : `${(element.radius || 0) * PX}px`;
    style.push(`background:#${element.fill || "transparent"}`, `border-radius:${radius}`);
    if (element.lineColor) style.push(`border:${element.lineWidth || 1}px solid #${element.lineColor}`);
    if (element.fillTransparency) style.push(`opacity:${1 - element.fillTransparency / 100}`);
    return `<div class="el" style="${style.join(";")}"></div>`;
  }
  if (element.kind === "image") {
    style.push(`object-fit:${element.fit || "cover"}`);
    return `<img class="el" alt="" src="${escapeHtml(element.assetPath || "")}" style="${style.join(";")}"/>`;
  }
  if (element.kind === "table" && element.table) {
    const rows = element.table.rows.map((row, index) => `<tr>${row.map((cell) => index === 0 ? `<th>${escapeHtml(cell)}</th>` : `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("");
    return `<table class="el" style="${style.join(";")};border-collapse:collapse">${rows}</table>`;
  }
  if (element.kind === "chart" && element.chart) {
    return `<div class="el" style="${style.join(";")};border:1px solid #ccc;font:12px Calibri,sans-serif;padding:8px">Chart ${escapeHtml(element.chart.type)}: ${escapeHtml(element.chart.series.map((series) => series.name).join(", "))}</div>`;
  }
  return "";
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] || char);
}
