/** Deterministic text measurement. No canvas and no network. */

const CHAR_WIDTH_EM = 0.48;

export function wrapText(text: string, fontPt: number, widthInches: number): string[] {
  const charW = (fontPt * CHAR_WIDTH_EM) / 72;
  const capacity = Math.max(1, Math.floor(widthInches / charW));
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (next.length <= capacity) {
        current = next;
      } else {
        if (current) lines.push(current);
        current = word.length > capacity ? word.slice(0, capacity) : word;
        if (word.length > capacity) {
          let rest = word.slice(capacity);
          while (rest.length > capacity) {
            lines.push(rest.slice(0, capacity));
            rest = rest.slice(capacity);
          }
          current = rest;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines.length ? lines : [""];
}

export function textHeight(lineCount: number, fontPt: number, lineHeight = 1.15): number {
  return (lineCount * fontPt * lineHeight) / 72;
}

export interface FitResult {
  fontSize: number;
  lines: string[];
  height: number;
  overflow: boolean;
  reduced: boolean;
}

export function fitText(text: string, width: number, height: number, preferred: number, minimum: number): FitResult {
  let size = preferred;
  let lines = wrapText(text, size, width);
  let block = textHeight(lines.length, size);
  while (size > minimum && block > height) {
    size -= 1;
    lines = wrapText(text, size, width);
    block = textHeight(lines.length, size);
  }
  return {
    fontSize: size,
    lines,
    height: block,
    overflow: block > height + 0.01,
    reduced: size < preferred,
  };
}

export function joinPoints(points: string[] | undefined): string {
  return (points ?? []).filter(Boolean).join("\n");
}
