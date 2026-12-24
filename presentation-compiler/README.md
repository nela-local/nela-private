# NELA Presentation Compiler v1

Compact `DeckSpec` JSON in. Editable PowerPoint out.

The future 0.8B model is expected to choose layouts, emphasis, and content. This package resolves theme tokens, geometry, type size, and native PPTX objects. It does not train a model and it does not require GBNF.

## Pipeline

```text
DeckSpec
  validateDeckSpec
  resolveTheme
  layoutDeck -> DeckIR
  emitPptx (PptxGenJS)
  diagnostics
```

Ordinary slides do not carry coordinates. `freeform` is the escape hatch: `box` is `[x, y, width, height]` on a 0–1000 grid, mapped onto the slide in inches (13.333×7.5 for 16:9).

## Commands

```bash
npm install
npm test
npm run acceptance

npx nela-ppt validate --input fixtures/local_ai.json
npx nela-ppt compile --input fixtures/local_ai.json --output dist/local_ai.pptx --diagnostics dist/diagnostics.json --ir dist/ir.json --preview-dir dist/preview
npx nela-ppt gallery --fixtures fixtures --output dist/gallery
npx nela-ppt analyze-html --input path/to/html --output reference_design_report.json
```

`compilePresentation(spec, options)` and `compileCandidate(json, options)` are the library entry points. `fromPresentationPlan` adapts the existing desktop `PresentationPlan` without changing that schema. The current HTML/PptxGenJS desktop path is left in place.

## Layouts

Fully laid out and emitted as native text and shapes: title, section, agenda, body, columns, bullets, numbered, takeaways, quote, definition, faq, executive summary, cards, stat, comparison, problem/solution, before/after, pros/cons, SWOT, process, timeline, roadmap, hierarchy/flow/layers/pyramid/hub diagrams, table, image+text, image grid, closing, freeform.

Charts use PptxGenJS native charts for bar, line, area, pie, doughnut, and scatter when the dataset is supplied. Grouped and stacked bars use the same bar chart with clustered or stacked grouping. The compiler does not invent values. A missing dataset fails the build.

Funnel stages are centered bars, not trapezoids. Venn draws at most three translucent ellipses. Diagrams over 12 nodes or 16 edges fail instead of dropping nodes. Connectors are line shapes, not PowerPoint connector sites.

## Themes

Fifteen token sets, including the existing NELA names as aliases (`corporate` → `corporate_light`, `midnight` → `corporate_dark`, `minimal`, `academic`, `cyber`, `sunset`, `ocean`, `forest`, `lavender`, `rose`, `slate`). Fonts are Calibri, Georgia, and Consolas. No fonts are downloaded. A brand hex in `style.accent` replaces the accent and picks black or white text from luminance.

## Diagnostics

`diagnostics.json` reports schema validity, compile success, slide and element counts, out-of-bounds boxes, text overflow, text/text overlaps, missing assets, rasterized slides (always 0; slides are not screenshotted into the PPTX), font reduction, repairs, and timings. Those numbers are counted from the IR and the run. They are not constants.

HTML previews are rendered from the same inch boxes as the PPTX. They are not a fidelity proof. PNG export is optional and was not wired to LibreOffice, because desktop compile must not require an office suite.

## HTML references

`analyze-html` reads markup and stylesheet text. It extracts colors, font declarations, slide counts, and a closest layout family. It does not run Playwright, does not compute CSS boxes, and does not claim a lossless HTML import. Remote web fonts and exact CSS gradients are reported as gaps.

## Limits that matter for a 0.8B model

See `src/limits.ts`. Prefer one slide document at a time. `assembleSlides` is just object assembly; generation of each slide stays independent. Recommended caps: 20 slides, 6 cards, 6 steps, 8 table rows, 4 chart series, 12 diagram nodes.

## Integration

Call the CLI from Rust or from the training loop. A serde sketch lives in `integration/deck_spec.rs` and is not part of the Tauri crate, so the desktop build is unchanged.

## Measured compiler time

On this machine (Linux, Node 24.18.0), repeating the acceptance slide set:

| Slides | Wall clock | PPTX size | Elements | Overflows | Out of bounds |
| --- | --- | --- | --- | --- | --- |
| 5 | 59 ms | 96,502 bytes | 54 | 0 | 0 |
| 10 | 15 ms | 153,255 bytes | 108 | 0 | 0 |
| 20 | 22 ms | 266,897 bytes | 216 | 0 | 0 |

The 5-slide figure includes first-call warmup. Heap growth on that call was about 2.9 MB. These are compiler times, not model inference times.

## Known limits

- No slide masters, transitions, or morph.
- Table column spans are not implemented.
- Scatter and horizontal-bar options depend on PptxGenJS support and are not separately goldened.
- Overlap detection flags text/text intersections. Cards beside connectors are allowed to meet.
- Text that still overflows at the minimum size is kept and warned. It is not deleted.
- Safe repair only fills ids, aspect ratio, theme, and known layout aliases. Strict mode rejects repairs.
