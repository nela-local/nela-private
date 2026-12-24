import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { compilePresentation } from "../src/compile.js";
import { analyzeHtml } from "../src/html/analyze.js";
import { fromPresentationPlan } from "../src/legacy.js";
import { validateDeckSpec } from "../src/validate.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const localAi = JSON.parse(readFileSync(path.join(root, "fixtures/local_ai.json"), "utf8"));

test("acceptance deck compiles five editable slides", async () => {
  const result = await compilePresentation(localAi, { assetRoot: path.join(root, "fixtures") });
  assert.equal(result.valid, true);
  assert.ok(result.pptx);
  assert.equal(result.pptx.subarray(0, 2).toString(), "PK");
  assert.equal(result.diagnostics.slide_count, 5);
  assert.equal(result.diagnostics.rasterized_slide_count, 0);
  assert.equal(result.diagnostics.out_of_bounds_elements, 0);
  assert.equal(result.diagnostics.text_overflow_count, 0);
  const zip = await JSZip.loadAsync(result.pptx);
  const slides = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  assert.equal(slides.length, 5);
  const xml = await Promise.all(slides.map((name) => zip.files[name]!.async("string")));
  const all = xml.join("\n");
  for (const phrase of ["Local AI", "Cloud AI", "On-device inference", "Privacy", "The Opportunity"]) {
    assert.match(all, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(all, /<p:sp|<p:cxnSp|<a:t/);
  assert.equal(result.ir?.slides.map((slide) => slide.layout).join(","), "title,comparison,process,cards,closing");
});

test("hero title keeps a solid accent fill behind white text", async () => {
  const result = await compilePresentation(localAi);
  assert.equal(result.valid, true);
  const zip = await JSZip.loadAsync(result.pptx!);
  const xml = await zip.files["ppt/slides/slide1.xml"]!.async("string");
  assert.match(xml, /srgbClr val="1F4E79"/);
  assert.match(xml, /srgbClr val="FFFFFF"/);
  assert.doesNotMatch(xml, /<a:prstGeom prst="rect"><a:avLst><\/a:avLst><\/a:prstGeom><a:ln><\/a:ln>/);
});

test("readable body layouts keep bullets, cards, closings, and titles", async () => {
  const spec = {
    schema_version: "1.0.0",
    title: "CNN",
    theme: "corporate_light",
    slides: [
      { id: "s1", layout: "title", title: "How Computers See Images (IMAGE_LEFT)" },
      { id: "s2", layout: "bullets", title: "Points", points: ["A convolutional network filters an image", "The kernel slides across the input"] },
      { id: "s3", layout: "cards", title: "Layers", cards: [
        { heading: "Convolution combines the input feature map with a learned kernel" },
        { heading: "Pooling reduces the spatial size of the representation" },
      ] },
      { id: "s4", layout: "closing", title: "Key Takeaways and Where to Learn More", message: "Key Takeaways and Where to Learn More", points: ["Fresher answers", "Grounded in your data"] },
    ],
  };
  const result = await compilePresentation(spec);
  assert.equal(result.valid, true);
  const slides = result.ir!.slides;
  assert.equal(slides[0]?.elements.find((item) => item.kind === "text")?.text, "How Computers See Images");
  const bullets = slides[1]!.elements.filter((item) => item.kind === "text" && item.text !== "Points");
  assert.equal(bullets.every((item) => item.valign === "top"), true);
  const cardText = slides[2]!.elements.find((item) => item.text?.startsWith("Convolution combines"));
  assert.ok(cardText);
  assert.ok(cardText!.box.h > 0.6);
  const closing = slides[3]!.elements.map((item) => item.text);
  assert.equal(closing.filter((item) => item === "Key Takeaways and Where to Learn More").length, 1);
  assert.ok(closing.includes("Fresher answers"));
});

test("identical input produces identical geometry", async () => {
  const first = await compilePresentation(localAi);
  const second = await compilePresentation(localAi);
  assert.deepEqual(
    first.ir?.slides.map((slide) => slide.elements.map((element) => element.box)),
    second.ir?.slides.map((slide) => slide.elements.map((element) => element.box)),
  );
});

test("rejects an unknown layout and a bad version", () => {
  const layout = validateDeckSpec({ ...localAi, slides: [{ layout: "origami" }] });
  assert.equal(layout.errors.some((item) => item.code === "UNSUPPORTED_LAYOUT"), true);
  const version = validateDeckSpec({ ...localAi, schema_version: "9.0.0" });
  assert.equal(version.errors.some((item) => item.code === "UNSUPPORTED_SCHEMA_VERSION"), true);
});

test("does not invent chart numbers", async () => {
  const spec = {
    schema_version: "1.0.0",
    title: "Chart",
    slides: [{ id: "s1", layout: "chart", title: "Missing", chart: { type: "bar", data_ref: "nope", x: "year", y: ["revenue"] } }],
  };
  const result = await compilePresentation(spec);
  assert.equal(result.valid, false);
  assert.equal(result.diagnostics.errors.some((item) => item.code === "MISSING_DATASET"), true);
  assert.equal(result.pptx, undefined);
});

test("legacy PresentationPlan adapter keeps the old layout names explicit", async () => {
  const spec = fromPresentationPlan({
    theme: "academic",
    output_name: "Legacy",
    slides: [{ title: "Notes", layout: "BULLET", bullets: ["One", "Two"], notes: "Say this" }],
  });
  assert.equal(spec.slides[0]?.layout, "bullets");
  const result = await compilePresentation(spec);
  assert.equal(result.valid, true);
  const zip = await JSZip.loadAsync(result.pptx!);
  const notes = Object.keys(zip.files).find((name) => /notesSlides\/notesSlide\d+\.xml$/.test(name));
  assert.ok(notes);
  const xml = await zip.files[notes]!.async("string");
  assert.match(xml, /Say this/);
});

test("html analysis reports partial coverage instead of a fake import", () => {
  const html = `<html><head><style>.slide{display:grid}.card{}</style></head><body><section class="slide"><h1>Title</h1></section><link href="https://fonts.googleapis.com/css?family=Inter"></head>`;
  const report = analyzeHtml(html);
  assert.equal(report.coverage, "partial");
  assert.ok(report.missing.includes("remote_web_font"));
  assert.equal(report.editable_if_compiled, true);
});

test("diagram over the v1 limit fails closed", async () => {
  const nodes = Array.from({ length: 13 }, (_, index) => ({ id: `n${index}`, label: `N${index}` }));
  const result = await compilePresentation({
    schema_version: "1.0.0",
    title: "Too big",
    slides: [{ id: "s1", layout: "diagram", title: "Graph", nodes }],
  });
  assert.equal(result.valid, false);
  assert.equal(result.diagnostics.errors.some((item) => item.code === "DIAGRAM_TOO_COMPLEX"), true);
});
