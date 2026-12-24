---
name: pptx
description: >-
  Use whenever the deliverable is a slide deck or presentation. Prefer
  generate_presentation (HTML deck) over ad-hoc markdown slides.
---

# NELA presentation skill (`generate_presentation`)

Create decks with `generate_presentation` (self-contained `html`, one element per slide with class `slide`).
The host also writes a `.pptx` next to the preview so the deck can be opened or shared in PowerPoint.

Follow-up edits use `edit_presentation` with slide-scoped ops. Do not regenerate the deck.

## Requirements

- Light backgrounds, dark readable text unless the user asks for dark mode
- One idea per slide; substantial plain-language copy, not title-only slides
- Consistent theme; title slide + section dividers + closing slide when appropriate
- Charts via `render_chart` + `data-nela-chart` markers when plotting data
- Edits name the slide and the change (`set_text`, `replace_slide`, `insert_slide`, `delete_slide`, `move_slide`)
- Never claim a file is PowerPoint unless the tool result includes `pptxPath`

## Anti-patterns

- Calling `generate_presentation` again when the user asked to change an existing deck
- Using `generate_html` for a multi-slide deck when `generate_presentation` exists
- Sparse decks with only headings and no explanatory copy
- Inventing Chart.js snippets instead of host chart markers
