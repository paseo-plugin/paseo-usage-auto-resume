import type { PluginSurfaceProps } from "@getpaseo/plugin/client";

export type Theme = PluginSurfaceProps["theme"];
export type Colors = Theme["colors"];

/** One spacing scale for every surface: gaps, padding and margins come from here, nowhere else. */
export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, huge: 48 } as const;

/** Corner radii: controls, inner tiles, cards, hero panels, and fully round pills. */
export const radius = { sm: 7, md: 10, lg: 14, xl: 18, xxl: 22, pill: 999 } as const;

/** Control heights; the compact touch layouts add hit slop rather than growing the control. */
export const controlHeight = { sm: 28, md: 34, lg: 44 } as const;

export type TextVariant = "hero" | "display" | "heading" | "title" | "body" | "label" | "caption" | "eyebrow";

/** One type scale. Strong contrast between display type and quiet captions; digits use `numeric`. */
export const typeScale = {
  hero: { fontSize: 40, lineHeight: 44, fontWeight: "700", letterSpacing: -1.2 },
  display: { fontSize: 28, lineHeight: 32, fontWeight: "700", letterSpacing: -0.6 },
  heading: { fontSize: 20, lineHeight: 26, fontWeight: "700", letterSpacing: -0.3 },
  title: { fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.1 },
  body: { fontSize: 14, lineHeight: 21, fontWeight: "400" },
  label: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  caption: { fontSize: 12, lineHeight: 17, fontWeight: "400" },
  eyebrow: { fontSize: 11, lineHeight: 14, fontWeight: "700", letterSpacing: 0.9, textTransform: "uppercase" as const },
} as const satisfies Record<TextVariant, { fontSize: number; lineHeight: number; fontWeight: "400" | "500" | "600" | "700"; letterSpacing?: number; textTransform?: "uppercase" }>;

export const numeric = { fontVariant: ["tabular-nums" as const] };

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger";
export type TextTone = "default" | "muted" | Exclude<Tone, "neutral">;

interface Rgba { r: number; g: number; b: number; a: number }

/** Reads `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`; anything else is left alone by the helpers below. */
function parse(color: string): Rgba | null {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color.trim())?.[1];
  if (hex && (hex.length === 3 || hex.length === 6 || hex.length === 8)) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    const channel = (at: number) => parseInt(full.slice(at, at + 2), 16);
    return { r: channel(0), g: channel(2), b: channel(4), a: full.length === 8 ? channel(6) / 255 : 1 };
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(color.trim());
  if (!fn) return null;
  const alpha = fn[4] === undefined ? 1 : fn[4].endsWith("%") ? Number(fn[4].slice(0, -1)) / 100 : Number(fn[4]);
  return { r: Number(fn[1]), g: Number(fn[2]), b: Number(fn[3]), a: alpha };
}

const css = ({ r, g, b, a }: Rgba) => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`;

/** `color` at `opacity`; the color itself when it is not one this can read. */
export function alpha(color: string, opacity: number): string {
  const rgba = parse(color);
  return rgba ? css({ ...rgba, a: rgba.a * opacity }) : color;
}

/** A solid blend of `top` over `base`, for hover and pressed fills that must stay opaque. */
export function mix(base: string, top: string, amount: number): string {
  const from = parse(base);
  const to = parse(top);
  if (!from || !to) return base;
  const blend = (a: number, b: number) => a + (b - a) * amount;
  return css({ r: blend(from.r, to.r), g: blend(from.g, to.g), b: blend(from.b, to.b), a: from.a });
}

function luminance(color: string): number | null {
  const rgba = parse(color);
  if (!rgba) return null;
  const linear = (value: number) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgba.r) + 0.7152 * linear(rgba.g) + 0.0722 * linear(rgba.b);
}

function contrast(a: string, b: string): number {
  const first = luminance(a);
  const second = luminance(b);
  if (first === null || second === null) return 1;
  const [light, dark] = first > second ? [first, second] : [second, first];
  return (light + 0.05) / (dark + 0.05);
}

/** True for a dark host theme, so shadows and tint strengths follow the surface it sits on. */
export function isDark(colors: Colors): boolean {
  const value = luminance(colors.surface0);
  return value === null ? true : value < 0.4;
}

/** The theme color that reads best on a solid fill: its own foreground, or the page or text color. */
export function readableOn(fill: string, colors: Colors): string {
  const candidates = [colors.accentForeground, colors.surface0, colors.foreground];
  return candidates.reduce((best, candidate) => (contrast(fill, candidate) > contrast(fill, best) ? candidate : best));
}

export interface ToneColors {
  /** Text and icons in the tone. */
  fg: string;
  /** A soft fill behind a badge or banner. */
  soft: string;
  /** The border of a soft fill. */
  edge: string;
  /** The tone as a solid fill, and the color readable on it. */
  solid: string;
  onSolid: string;
}

/** Every tone resolved from the host theme, so light and dark follow Paseo without a palette of our own. */
export function toneColors(colors: Colors, tone: Tone): ToneColors {
  if (tone === "neutral") {
    return {
      fg: colors.foregroundMuted,
      soft: colors.surface2,
      edge: colors.border,
      solid: colors.foreground,
      onSolid: colors.surface0,
    };
  }
  const base = { accent: colors.accent, success: colors.statusSuccess, warning: colors.statusWarning, danger: colors.statusDanger }[tone];
  return { fg: base, soft: alpha(base, isDark(colors) ? 0.15 : 0.1), edge: alpha(base, isDark(colors) ? 0.3 : 0.35), solid: base, onSolid: readableOn(base, colors) };
}

export function textColor(colors: Colors, tone: TextTone): string {
  switch (tone) {
    case "default": return colors.foreground;
    case "muted": return colors.foregroundMuted;
    case "accent": return colors.accent;
    case "success": return colors.statusSuccess;
    case "warning": return colors.statusWarning;
    case "danger": return colors.statusDanger;
  }
}

/** Tone of a usage meter: calm until three quarters, then warning, then danger from 90%. */
export function usageTone(percent: number): "accent" | "success" | "warning" | "danger" {
  return percent >= 90 ? "danger" : percent >= 75 ? "warning" : "accent";
}

/** A card's resting edge, slightly quieter than a control border. */
export function hairline(colors: Colors): string {
  return alpha(colors.foreground, isDark(colors) ? 0.09 : 0.1);
}

/** Soft elevation for light themes; dark surfaces stay flat and rely on tint and edge instead. */
export function cardLift(colors: Colors) {
  return isDark(colors)
    ? {}
    : { shadowColor: "#000000", shadowOpacity: 0.06, shadowRadius: 14, shadowOffset: { width: 0, height: 4 } };
}

/** The accent at a quiet strength, for hero panels and selected surfaces. */
export function accentSoft(colors: Colors, strength = 0.1): string {
  return alpha(colors.accent, strength);
}
