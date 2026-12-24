/**
 * Slide-scoped deck edits. The rest of the HTML is left in place, and each
 * op returns a one-line note so the chat can say exactly what changed.
 * Slide numbers in ops are 1-based, matching how people talk about decks.
 */

import {
  countFreeformSlides,
  getFreeformSlideBlock,
  insertSlideIntoFreeformHtml,
  listFreeformSlideTitles,
  moveSlideInFreeformHtml,
  removeSlideFromFreeformHtml,
  replaceFreeformSlideBlock,
} from "./freeformHtmlSlideEdit";

export type DeckOp =
  | { op: "set_text"; slide: number; find: string; replace: string }
  | { op: "replace_slide"; slide: number; html: string }
  | {
      op: "insert_slide";
      /** 0 inserts at the start. N inserts after slide N. */
      after: number;
      html?: string;
      title?: string;
      bullets?: string[];
    }
  | { op: "delete_slide"; slide: number }
  | { op: "move_slide"; from: number; to: number };

export type DeckTransformResult = {
  html: string;
  changes: string[];
  slideCount: number;
  titles: string[];
};

function slideLabel(html: string, index0: number): string {
  const title = listFreeformSlideTitles(html)[index0]?.trim();
  return title ? `slide ${index0 + 1} (“${title}”)` : `slide ${index0 + 1}`;
}

function assertSlide(html: string, slide1: number, what: string): number {
  const n = countFreeformSlides(html);
  if (!Number.isFinite(slide1) || slide1 < 1 || slide1 > n) {
    throw new Error(
      `${what} needs a slide from 1 to ${n} (got ${slide1}).`
    );
  }
  return slide1 - 1;
}

function ensureSlideMarkup(html: string): string {
  const block = html.trim();
  if (!/\bclass\s*=\s*["'][^"']*\bslide\b/i.test(block) && !/\bdata-nela-slide\b/i.test(block)) {
    throw new Error(
      "Slide HTML must be one element with class \"slide\" (the same shape as the other slides)."
    );
  }
  return block;
}

function insertRawBlock(html: string, index0: number, block: string): string {
  const n = countFreeformSlides(html);
  const piece = block.endsWith("\n") ? block : `${block}\n`;
  if (index0 >= n) {
    const last = getFreeformSlideBlock(html, n - 1);
    return replaceFreeformSlideBlock(html, n - 1, `${last}\n${piece}`);
  }
  const existing = getFreeformSlideBlock(html, index0);
  return replaceFreeformSlideBlock(html, index0, `${piece}${existing}`);
}

export function applyDeckTransforms(
  html: string,
  ops: DeckOp[]
): DeckTransformResult {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new Error("Provide at least one slide edit.");
  }
  if (countFreeformSlides(html) < 1) {
    throw new Error("This file is not a slide deck.");
  }

  let next = html;
  const changes: string[] = [];

  for (const raw of ops) {
    const op = raw?.op;
    if (op === "set_text") {
      const at = assertSlide(next, raw.slide, "set_text");
      const find = String(raw.find ?? "");
      if (!find) throw new Error("set_text needs the exact text to find.");
      const block = getFreeformSlideBlock(next, at);
      if (!block.includes(find)) {
        throw new Error(
          `“${find.slice(0, 80)}” was not found on ${slideLabel(next, at)}.`
        );
      }
      const label = slideLabel(next, at);
      const updated = block.replace(find, String(raw.replace ?? ""));
      next = replaceFreeformSlideBlock(next, at, updated);
      changes.push(
        `${label}: replaced “${find.slice(0, 60)}” with “${String(raw.replace ?? "").slice(0, 60)}”.`
      );
      continue;
    }

    if (op === "replace_slide") {
      const at = assertSlide(next, raw.slide, "replace_slide");
      const label = slideLabel(next, at);
      next = replaceFreeformSlideBlock(next, at, ensureSlideMarkup(String(raw.html ?? "")));
      changes.push(`${label}: replaced the whole slide.`);
      continue;
    }

    if (op === "delete_slide") {
      const at = assertSlide(next, raw.slide, "delete_slide");
      const label = slideLabel(next, at);
      next = removeSlideFromFreeformHtml(next, at);
      changes.push(`Removed ${label}.`);
      continue;
    }

    if (op === "move_slide") {
      const from = assertSlide(next, raw.from, "move_slide");
      const n = countFreeformSlides(next);
      const to1 = raw.to;
      if (!Number.isFinite(to1) || to1 < 1 || to1 > n) {
        throw new Error(`move_slide destination must be from 1 to ${n}.`);
      }
      const label = slideLabel(next, from);
      next = moveSlideInFreeformHtml(next, from, to1 - 1);
      changes.push(`Moved ${label} to position ${to1}.`);
      continue;
    }

    if (op === "insert_slide") {
      const after = Number(raw.after);
      const n = countFreeformSlides(next);
      if (!Number.isFinite(after) || after < 0 || after > n) {
        throw new Error(`insert_slide "after" must be 0 (start) through ${n}.`);
      }
      const index0 = after;
      if (typeof raw.html === "string" && raw.html.trim()) {
        next = insertRawBlock(next, index0, ensureSlideMarkup(raw.html));
      } else if (raw.title || (raw.bullets && raw.bullets.length)) {
        next = insertSlideIntoFreeformHtml(
          next,
          {
            title: String(raw.title ?? "New slide"),
            bullets: Array.isArray(raw.bullets) ? raw.bullets.map(String) : [],
          },
          index0
        );
      } else {
        throw new Error("insert_slide needs html, or a title and bullets.");
      }
      const where = after === 0 ? "at the start" : `after slide ${after}`;
      changes.push(`Inserted a slide ${where}.`);
      continue;
    }

    throw new Error(`Unknown slide edit “${String(op)}”.`);
  }

  return {
    html: next,
    changes,
    slideCount: countFreeformSlides(next),
    titles: listFreeformSlideTitles(next),
  };
}
