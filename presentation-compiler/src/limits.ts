/** Recommended generation limits for a ~0.8B model. Exceeding them warns; it does not rewrite content. */
export const LIMITS = {
  slides: 20,
  titleChars: 120,
  bodyChars: 700,
  points: 8,
  cards: 6,
  steps: 6,
  tableRows: 8,
  tableCols: 6,
  chartSeries: 4,
  chartCategories: 8,
  diagramNodes: 12,
  diagramEdges: 16,
  freeformElements: 24,
  nestingNote: "DeckSpec slides are flat. Do not nest layouts.",
} as const;
