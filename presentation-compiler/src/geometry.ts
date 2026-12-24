import type { AspectRatio, Box } from "./types.js";

export const SLIDE_SIZE: Record<AspectRatio, { w: number; h: number }> = {
  "16:9": { w: 13.333, h: 7.5 },
  "4:3": { w: 10, h: 7.5 },
  "16:10": { w: 13.333, h: 8.333 },
};

export function box(x: number, y: number, w: number, h: number): Box {
  return { x, y, w, h };
}

export function inset(frame: Box, margin: number): Box {
  return {
    x: frame.x + margin,
    y: frame.y + margin,
    w: Math.max(0, frame.w - margin * 2),
    h: Math.max(0, frame.h - margin * 2),
  };
}

export function splitRow(frame: Box, count: number, gap: number): Box[] {
  if (count <= 0) return [];
  const totalGap = gap * (count - 1);
  const w = (frame.w - totalGap) / count;
  return Array.from({ length: count }, (_, index) => ({
    x: frame.x + index * (w + gap),
    y: frame.y,
    w,
    h: frame.h,
  }));
}

export function splitColumn(frame: Box, count: number, gap: number): Box[] {
  if (count <= 0) return [];
  const totalGap = gap * (count - 1);
  const h = (frame.h - totalGap) / count;
  return Array.from({ length: count }, (_, index) => ({
    x: frame.x,
    y: frame.y + index * (h + gap),
    w: frame.w,
    h,
  }));
}

/** Map a 0–1000 normalized box onto the physical slide, in inches. */
export function fromNormalized(spec: [number, number, number, number], slideW: number, slideH: number): Box {
  const [x, y, w, h] = spec;
  return {
    x: (x / 1000) * slideW,
    y: (y / 1000) * slideH,
    w: (w / 1000) * slideW,
    h: (h / 1000) * slideH,
  };
}

export function intersects(a: Box, b: Box, padding = 0.02): boolean {
  return (
    a.x + a.w > b.x + padding &&
    b.x + b.w > a.x + padding &&
    a.y + a.h > b.y + padding &&
    b.y + b.h > a.y + padding
  );
}

export function outside(element: Box, slide: Box, epsilon = 0.02): boolean {
  return (
    element.x < slide.x - epsilon ||
    element.y < slide.y - epsilon ||
    element.x + element.w > slide.x + slide.w + epsilon ||
    element.y + element.h > slide.y + slide.h + epsilon
  );
}

export function area(frame: Box): number {
  return Math.max(0, frame.w) * Math.max(0, frame.h);
}
