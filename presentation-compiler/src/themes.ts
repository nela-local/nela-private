import type { StyleMods } from "./types.js";

export interface ThemeTokens {
  id: string;
  aliases: string[];
  display: string;
  body: string;
  mono: string;
  background: string;
  surface: string;
  surfaceAlt: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentSecondary: string;
  success: string;
  warning: string;
  danger: string;
  border: string;
  onAccent: string;
  chart: string[];
  gradient?: [string, string];
  radius: number;
}

const SANS = "Calibri";
const SERIF = "Georgia";
const MONO = "Consolas";

function theme(partial: ThemeTokens): ThemeTokens {
  return partial;
}

export const THEMES: ThemeTokens[] = [
  theme({
    id: "corporate_light",
    aliases: ["corporate", "corporate_light"],
    display: SANS, body: SANS, mono: MONO,
    background: "F4F7FB", surface: "FFFFFF", surfaceAlt: "E7EEF6",
    text: "1B2838", textSecondary: "3E5166", textMuted: "6A7C90",
    accent: "1F4E79", accentSecondary: "2E75B6", success: "2E7D32", warning: "B26A00", danger: "A33B3B",
    border: "D5DEE8", onAccent: "FFFFFF",
    chart: ["1F4E79", "2E75B6", "5B9BD5", "8FA8C4", "C5D4E8"],
    radius: 0.08,
  }),
  theme({
    id: "corporate_dark",
    aliases: ["midnight", "corporate_dark"],
    display: SANS, body: SANS, mono: MONO,
    background: "121826", surface: "1C2638", surfaceAlt: "27344A",
    text: "F2F5F8", textSecondary: "C5D0DC", textMuted: "8EA0B5",
    accent: "7EB6FF", accentSecondary: "3D7EDB", success: "7DCEA0", warning: "F0C36A", danger: "E07A7A",
    border: "33445C", onAccent: "0E1520",
    chart: ["7EB6FF", "3D7EDB", "B9D4FF", "8FA8C4", "D6E4F5"],
    radius: 0.08,
  }),
  theme({
    id: "modern_minimal",
    aliases: ["minimal", "modern_minimal"],
    display: SANS, body: SANS, mono: MONO,
    background: "FFFFFF", surface: "F6F6F6", surfaceAlt: "EEEEEE",
    text: "1A1A1A", textSecondary: "404040", textMuted: "737373",
    accent: "111111", accentSecondary: "4F4F4F", success: "2F6F4E", warning: "8A5A00", danger: "8E2F2F",
    border: "E4E4E4", onAccent: "FFFFFF",
    chart: ["111111", "4F4F4F", "8A8A8A", "B5B5B5", "D4D4D4"],
    radius: 0.04,
  }),
  theme({
    id: "academic",
    aliases: ["academic"],
    display: SERIF, body: SANS, mono: MONO,
    background: "FBF8F3", surface: "FFFFFF", surfaceAlt: "F0EBE3",
    text: "2C2416", textSecondary: "4E4336", textMuted: "7A6E60",
    accent: "6B3E26", accentSecondary: "8C5A3C", success: "3E5C3A", warning: "8A6232", danger: "7A3030",
    border: "E4D9CC", onAccent: "FFFFFF",
    chart: ["6B3E26", "8C5A3C", "3E5C3A", "A98467", "D4C4B0"],
    radius: 0.04,
  }),
  theme({
    id: "technology",
    aliases: ["cyber", "neon", "technology"],
    display: SANS, body: SANS, mono: MONO,
    background: "0E1412", surface: "16211C", surfaceAlt: "213029",
    text: "E7F6EF", textSecondary: "B7D0C4", textMuted: "7F9C8E",
    accent: "3DDC97", accentSecondary: "1FA971", success: "3DDC97", warning: "E6C15A", danger: "FF6B6B",
    border: "2C4036", onAccent: "062117",
    chart: ["3DDC97", "1FA971", "8CF0C4", "F2F2F2", "7F9C8E"],
    radius: 0.06,
  }),
  theme({
    id: "investor_pitch",
    aliases: ["sunset", "investor_pitch"],
    display: SANS, body: SANS, mono: MONO,
    background: "FFF8F3", surface: "FFFFFF", surfaceAlt: "FDE8DA",
    text: "2B211C", textSecondary: "5C463C", textMuted: "8C7268",
    accent: "C65D2E", accentSecondary: "E39B6A", success: "3E7A4F", warning: "C65D2E", danger: "A33B3B",
    border: "F0D7C8", onAccent: "FFFFFF",
    chart: ["C65D2E", "E39B6A", "2B211C", "8C7268", "F0D7C8"],
    radius: 0.1,
  }),
  theme({
    id: "editorial",
    aliases: ["editorial", "rose"],
    display: SERIF, body: SANS, mono: MONO,
    background: "F7F4EE", surface: "FFFDF8", surfaceAlt: "EFEAE0",
    text: "1C2431", textSecondary: "4A5464", textMuted: "7B7368",
    accent: "8C2F1F", accentSecondary: "C05A48", success: "3E5C3A", warning: "8A6232", danger: "8C2F1F",
    border: "D8D1C2", onAccent: "FFFFFF",
    chart: ["8C2F1F", "C05A48", "1C2431", "4A5464", "D8D1C2"],
    radius: 0.02,
  }),
  theme({
    id: "financial_report",
    aliases: ["slate", "financial_report"],
    display: SANS, body: SANS, mono: MONO,
    background: "F3F5F7", surface: "FFFFFF", surfaceAlt: "E6EBEF",
    text: "1E2933", textSecondary: "3D4C59", textMuted: "6D7B88",
    accent: "0F6E6E", accentSecondary: "148A8A", success: "0F6E6E", warning: "A16207", danger: "9F1239",
    border: "D5DEE5", onAccent: "FFFFFF",
    chart: ["0F6E6E", "148A8A", "1E2933", "6D7B88", "D5DEE5"],
    radius: 0.04,
  }),
  theme({
    id: "healthcare",
    aliases: ["ocean", "healthcare"],
    display: SANS, body: SANS, mono: MONO,
    background: "F4FBFC", surface: "FFFFFF", surfaceAlt: "E5F4F6",
    text: "12343A", textSecondary: "345E66", textMuted: "6A8B92",
    accent: "0E7490", accentSecondary: "22A3C2", success: "0F766E", warning: "B45309", danger: "BE123C",
    border: "D3E7EB", onAccent: "FFFFFF",
    chart: ["0E7490", "22A3C2", "0F766E", "345E66", "D3E7EB"],
    radius: 0.1,
  }),
  theme({
    id: "creative_studio",
    aliases: ["lavender", "creative_studio"],
    display: SANS, body: SANS, mono: MONO,
    background: "F7F5FB", surface: "FFFFFF", surfaceAlt: "EDE7F6",
    text: "2A2340", textSecondary: "51486A", textMuted: "7E7596",
    accent: "6D4AFF", accentSecondary: "B794F6", success: "0F766E", warning: "B45309", danger: "BE123C",
    border: "E0D8F0", onAccent: "FFFFFF",
    chart: ["6D4AFF", "B794F6", "2A2340", "51486A", "E0D8F0"],
    radius: 0.14,
  }),
  theme({
    id: "pastel",
    aliases: ["pastel"],
    display: SANS, body: SANS, mono: MONO,
    background: "FBF7F2", surface: "FFFFFF", surfaceAlt: "F3E6DA",
    text: "3A332C", textSecondary: "5E564E", textMuted: "8A8178",
    accent: "D98B73", accentSecondary: "8FB8A8", success: "6E9A86", warning: "D4A017", danger: "C46B6B",
    border: "EADFD4", onAccent: "3A332C",
    chart: ["D98B73", "8FB8A8", "E6C36A", "8AA0C8", "C9B6D6"],
    radius: 0.12,
  }),
  theme({
    id: "high_contrast",
    aliases: ["high_contrast"],
    display: SANS, body: SANS, mono: MONO,
    background: "FFFFFF", surface: "FFFFFF", surfaceAlt: "F2F2F2",
    text: "000000", textSecondary: "1A1A1A", textMuted: "333333",
    accent: "000000", accentSecondary: "333333", success: "0B5F2A", warning: "7A4E00", danger: "8F0000",
    border: "000000", onAccent: "FFFFFF",
    chart: ["000000", "333333", "666666", "999999", "CCCCCC"],
    radius: 0,
  }),
  theme({
    id: "neutral_monochrome",
    aliases: ["neutral_monochrome"],
    display: SANS, body: SANS, mono: MONO,
    background: "F5F5F4", surface: "FFFFFF", surfaceAlt: "E7E5E4",
    text: "292524", textSecondary: "44403C", textMuted: "78716C",
    accent: "44403C", accentSecondary: "78716C", success: "3F6212", warning: "854D0E", danger: "7F1D1D",
    border: "D6D3D1", onAccent: "FFFFFF",
    chart: ["292524", "57534E", "78716C", "A8A29E", "D6D3D1"],
    radius: 0.06,
  }),
  theme({
    id: "vibrant_gradient",
    aliases: ["forest", "vibrant_gradient"],
    display: SANS, body: SANS, mono: MONO,
    background: "F3FBF6", surface: "FFFFFF", surfaceAlt: "E3F5EA",
    text: "123024", textSecondary: "24543C", textMuted: "5E7D6C",
    accent: "0F9F6E", accentSecondary: "14B8A6", success: "0F9F6E", warning: "CA8A04", danger: "DC2626",
    border: "D3EBDD", onAccent: "FFFFFF",
    chart: ["0F9F6E", "14B8A6", "123024", "5E7D6C", "D3EBDD"],
    gradient: ["0F9F6E", "14B8A6"],
    radius: 0.1,
  }),
  theme({
    id: "elegant_serif",
    aliases: ["elegant_serif"],
    display: SERIF, body: SERIF, mono: MONO,
    background: "F8F6F1", surface: "FFFCF7", surfaceAlt: "EFEAE2",
    text: "1F1A17", textSecondary: "4A4038", textMuted: "7A7068",
    accent: "7A1F2B", accentSecondary: "A14B4B", success: "3F5D45", warning: "8A6232", danger: "7A1F2B",
    border: "E4DCD2", onAccent: "FFFFFF",
    chart: ["7A1F2B", "A14B4B", "1F1A17", "4A4038", "E4DCD2"],
    radius: 0.02,
  }),
];

export function themeKnown(name: string | undefined): boolean {
  if (!name) return false;
  const requested = name.trim().toLowerCase();
  return THEMES.some((item) => item.id === requested || item.aliases.includes(requested));
}

export function resolveTheme(name: string | undefined, mods?: StyleMods): { theme: ThemeTokens; aliasFrom?: string } {
  const requested = (name || "corporate_light").trim().toLowerCase();
  const found = THEMES.find((item) => item.id === requested || item.aliases.includes(requested));
  const base = found ? { ...found } : { ...THEMES[0]! };
  if (mods?.accent && /^#?[0-9a-fA-F]{6}$/.test(mods.accent)) {
    const accent = mods.accent.replace("#", "").toUpperCase();
    base.accent = accent;
    base.onAccent = contrastText(accent);
    base.chart = [accent, base.accentSecondary, ...base.chart.slice(2)];
  } else if (mods?.accent) {
    const named = ACCENT_NAMES[mods.accent.toLowerCase()];
    if (named) {
      base.accent = named;
      base.onAccent = contrastText(named);
      base.chart = [named, ...base.chart.slice(1)];
    }
  }
  return { theme: base, aliasFrom: found && found.id !== requested ? requested : undefined };
}

const ACCENT_NAMES: Record<string, string> = {
  blue: "1F4E79",
  teal: "0F6E6E",
  green: "0F9F6E",
  red: "8C2F1F",
  orange: "C65D2E",
  purple: "6D4AFF",
  black: "111111",
};

export function contrastText(hex: string): string {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.62 ? "1A1A1A" : "FFFFFF";
}

export function densityScale(density: StyleMods["density"]): { margin: number; gutter: number; pad: number } {
  if (density === "compact") return { margin: 0.38, gutter: 0.14, pad: 0.12 };
  if (density === "spacious") return { margin: 0.62, gutter: 0.28, pad: 0.22 };
  return { margin: 0.48, gutter: 0.2, pad: 0.16 };
}
