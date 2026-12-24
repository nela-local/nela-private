import { SCHEMA_VERSION, type DeckSpec, type LayoutName, type SlideSpec } from "./types.js";

interface LegacySlide {
  title: string;
  layout: string;
  bullets?: string[];
  notes?: string;
  left_title?: string;
  right_title?: string;
}

interface LegacyPlan {
  slides: LegacySlide[];
  theme?: string;
  output_name?: string;
}

const LAYOUT_MAP: Record<string, LayoutName> = {
  TITLE: "title",
  SECTION: "section",
  BULLET: "bullets",
  TWO_COLUMN: "columns",
  IMAGE_LEFT: "image_text",
  BLANK: "body",
  STAT: "stat",
  QUOTE: "quote",
  CARDS: "cards",
  COMPARISON: "comparison",
  CENTERED: "closing",
};

/** Adapter from the existing NELA PresentationPlan. It does not change that schema. */
export function fromPresentationPlan(plan: LegacyPlan): DeckSpec {
  return {
    schema_version: SCHEMA_VERSION,
    title: plan.output_name || plan.slides[0]?.title || "Presentation",
    aspect_ratio: "16:9",
    theme: plan.theme || "corporate_light",
    slides: plan.slides.map((slide, index): SlideSpec => {
      const layout = LAYOUT_MAP[slide.layout] ?? "bullets";
      const base: SlideSpec = { id: `legacy_${index + 1}`, layout, title: slide.title, notes: slide.notes, points: slide.bullets };
      if (layout === "comparison") {
        base.left = { heading: slide.left_title || "Left", points: (slide.bullets ?? []).filter((_, i) => i % 2 === 0) };
        base.right = { heading: slide.right_title || "Right", points: (slide.bullets ?? []).filter((_, i) => i % 2 === 1) };
      }
      if (layout === "cards") {
        base.cards = (slide.bullets ?? []).map((bullet) => ({ heading: bullet }));
      }
      if (layout === "stat") {
        base.cards = (slide.bullets ?? []).map((bullet) => ({ value: bullet, heading: slide.title }));
      }
      if (layout === "quote") {
        base.message = slide.bullets?.[0] || slide.title;
        base.attribution = slide.bullets?.[1];
      }
      if (layout === "title") base.subtitle = slide.bullets?.[0];
      if (layout === "closing") base.message = slide.bullets?.join(" ");
      if (layout === "columns") {
        base.cards = [
          { heading: slide.left_title, points: (slide.bullets ?? []).filter((_, i) => i % 2 === 0) },
          { heading: slide.right_title, points: (slide.bullets ?? []).filter((_, i) => i % 2 === 1) },
        ];
      }
      return base;
    }),
  };
}
