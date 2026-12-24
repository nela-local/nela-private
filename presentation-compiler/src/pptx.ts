import PptxGenJSImport from "pptxgenjs";
import type { ChartSpec, DeckIR, IrElement } from "./types.js";

type Pptx = {
  defineLayout: (opts: { name: string; width: number; height: number }) => void;
  layout: string;
  title: string;
  author: string;
  subject: string;
  ShapeType: Record<string, string>;
  ChartType: Record<string, string>;
  addSlide: () => {
    background?: { color: string };
    addNotes: (notes: string) => void;
    addText: (text: string, opts: Record<string, unknown>) => void;
    addShape: (shape: string, opts: Record<string, unknown>) => void;
    addImage: (opts: Record<string, unknown>) => void;
    addChart: (type: string, data: unknown[], opts: Record<string, unknown>) => void;
    addTable: (rows: unknown[], opts: Record<string, unknown>) => void;
  };
  write: (opts: { outputType: string }) => Promise<Buffer | ArrayBuffer | Uint8Array>;
};

function createPptx(): Pptx {
  const Ctor = PptxGenJSImport as unknown as new () => Pptx;
  return new Ctor();
}

const CHART: Record<ChartSpec["type"], string> = {
  bar: "bar",
  bar_h: "bar",
  grouped_bar: "bar",
  stacked_bar: "bar",
  line: "line",
  area: "area",
  pie: "pie",
  donut: "doughnut",
  scatter: "scatter",
};

export async function emitPptx(ir: DeckIR): Promise<Buffer> {
  const pptx = createPptx();
  pptx.defineLayout({ name: "NELA", width: ir.width, height: ir.height });
  pptx.layout = "NELA";
  pptx.title = ir.title;
  pptx.author = ir.author || "NELA";
  pptx.subject = "NELA Presentation Compiler v1";

  for (const slideIr of ir.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: slideIr.background };
    if (slideIr.notes) slide.addNotes(slideIr.notes);
    const elements = [...slideIr.elements].sort((a, b) => a.z - b.z);
    for (const element of elements) {
      if (isFullBleedBackground(element, ir)) continue;
      draw(slide, pptx, element);
    }
  }
  const output = await pptx.write({ outputType: "nodebuffer" });
  return Buffer.isBuffer(output) ? output : Buffer.from(output as ArrayBuffer);
}

function isFullBleedBackground(element: IrElement, ir: DeckIR): boolean {
  return element.kind === "shape" && element.z === 0 && element.box.x === 0 && element.box.y === 0 && Math.abs(element.box.w - ir.width) < 0.01 && Math.abs(element.box.h - ir.height) < 0.01 && !element.gradient;
}

function draw(slide: ReturnType<Pptx["addSlide"]>, pptx: Pptx, element: IrElement): void {
  const box = { x: element.box.x, y: element.box.y, w: element.box.w, h: element.box.h };
  if (element.kind === "text") {
    slide.addText(element.text || "", {
      ...box,
      fontFace: element.fontFace || "Calibri",
      fontSize: element.fontSize || 14,
      bold: Boolean(element.bold),
      italic: Boolean(element.italic),
      color: element.color || "1A1A1A",
      align: element.align || "left",
      valign: element.valign || "top",
      margin: 0,
      wrap: true,
      fit: element.overflow ? "shrink" : undefined,
    });
    return;
  }
  if (element.kind === "shape") {
    const shape = pptx.ShapeType[element.shape === "roundRect" ? "roundRect" : element.shape === "ellipse" ? "ellipse" : element.shape === "line" ? "line" : element.shape === "rightArrow" ? "rightArrow" : element.shape === "chevron" ? "chevron" : element.shape === "triangle" ? "triangle" : "rect"];
    slide.addShape(shape, {
      ...box,
      // pptxgenjs 4.0.1 writes an empty fill for type "grad", which leaves white hero text on the light background.
      fill: element.gradient
        ? { color: element.gradient.colors[0] }
        : element.shape === "line"
          ? undefined
          : { color: element.fill || "FFFFFF", transparency: element.fillTransparency },
      line: element.lineColor ? { color: element.lineColor, width: element.lineWidth ?? 1 } : undefined,
      rectRadius: element.radius,
    });
    return;
  }
  if (element.kind === "image" && element.assetPath) {
    slide.addImage({
      path: element.assetPath,
      ...box,
      sizing: { type: element.fit || "cover", x: box.x, y: box.y, w: box.w, h: box.h },
    });
    return;
  }
  if (element.kind === "chart" && element.chart) {
    const chartType = pptx.ChartType[CHART[element.chart.type]] ?? pptx.ChartType.bar;
    slide.addChart(chartType, element.chart.series.map((series) => ({
      name: series.name,
      labels: element.chart!.labels,
      values: series.values,
    })), {
      ...box,
      showLegend: element.chart.series.length > 1,
      showTitle: false,
      chartColors: element.chart.colors,
      barGrouping: element.chart.type === "stacked_bar" ? "stacked" : "clustered",
      barGapWidthPct: 40,
      catAxisOrientation: element.chart.type === "bar_h" ? "maxMin" : undefined,
      valAxisHidden: element.chart.type === "pie" || element.chart.type === "donut",
      showValue: false,
    });
    return;
  }
  if (element.kind === "table" && element.table) {
    const header = element.table.header;
    slide.addTable(
      element.table.rows.map((row, rowIndex) => row.map((cell, columnIndex) => ({
        text: cell,
        options: {
          fill: { color: header && rowIndex === 0 ? (element.table?.headerColor || "1F4E79") : rowIndex % 2 === 0 ? "F7F9FB" : "FFFFFF" },
          color: header && rowIndex === 0 ? (element.table?.headerText || "FFFFFF") : "1B2838",
          bold: header && rowIndex === 0,
          align: looksNumeric(cell) ? "right" as const : "left" as const,
          valign: "middle" as const,
          ...(element.table?.highlight?.row === rowIndex || element.table?.highlight?.column === columnIndex
            ? { fill: { color: "E7EEF6" } }
            : {}),
        },
      }))),
      {
        ...box,
        colW: element.table.colW,
        border: [{ pt: 0.5, color: "D5DEE8" }, { pt: 0.5, color: "D5DEE8" }, { pt: 0.5, color: "D5DEE8" }, { pt: 0.5, color: "D5DEE8" }],
        fontFace: "Calibri",
        fontSize: element.table.rows.length > 8 ? 11 : 13,
        color: "1B2838",
        valign: "middle",
      },
    );
  }
}

function looksNumeric(value: string): boolean {
  return /^-?\d[\d,]*(?:\.\d+)?%?$/.test(value.trim());
}
