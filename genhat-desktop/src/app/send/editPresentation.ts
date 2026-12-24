/**
 * Apply slide-scoped edits to an existing HTML deck and write a sibling .pptx
 * so the user can open or share it in PowerPoint without a separate export.
 */

import { Api } from "../../api";
import { materializeHtmlAsPptxArtifact } from "../artifactDownload";
import { editedOutputName } from "../artifactEdit";
import { listFreeformSlideTitles } from "./freeformHtmlSlideEdit";
import { applyDeckTransforms, type DeckOp } from "./deckTransforms";

export type PublishedDeck = {
  htmlPath: string;
  pptxPath: string | null;
  pptxWarning?: string;
  changes: string[];
  slides: { n: number; title: string }[];
};

function slideIndex(html: string) {
  return listFreeformSlideTitles(html).map((title, i) => ({
    n: i + 1,
    title: title || "(untitled)",
  }));
}

export async function publishDeckFiles(
  htmlPath: string,
  html: string
): Promise<{ htmlPath: string; pptxPath: string | null; pptxWarning?: string }> {
  const outputName = editedOutputName(htmlPath);
  const nextHtmlPath = await Api.writeArtifactCopy(htmlPath, html, outputName);
  try {
    const pptxPath = await materializeHtmlAsPptxArtifact(nextHtmlPath);
    return { htmlPath: nextHtmlPath, pptxPath };
  } catch (err) {
    return {
      htmlPath: nextHtmlPath,
      pptxPath: null,
      pptxWarning: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function editExistingPresentation(args: {
  path: string;
  ops: DeckOp[];
}): Promise<PublishedDeck> {
  const html = await Api.readFileText(args.path);
  const transformed = applyDeckTransforms(html, args.ops);
  const published = await publishDeckFiles(args.path, transformed.html);
  return {
    ...published,
    changes: transformed.changes,
    slides: slideIndex(transformed.html),
  };
}

export function deckSlideIndexFromHtml(html: string) {
  return slideIndex(html);
}
