import type { CSSProperties } from "react";

import type { FontFamily, LineHeight, ReaderSettings, ReaderTheme } from "@/components/reader/types";

/**
 * Reader look & feel: palettes for the app chrome, and the stylesheet that is
 * injected into each EPUB chapter (and mirrored by the TXT reader).
 */

export interface ThemePalette {
  label: string;
  bg: string;
  fg: string;
  muted: string;
  /** Hairlines and slider track. */
  line: string;
  /** Hover / pressed fill for controls. */
  active: string;
  /**
   * Paper tint for rendered pages (EPUB/PDF). The page is painted white and
   * multiplied with this color, so publisher "white boxes" take the tint too.
   * null = untinted.
   */
  tint: string | null;
}

export const THEMES: Record<ReaderTheme, ThemePalette> = {
  paper: { label: "纸白", bg: "#ffffff", fg: "#26231f", muted: "#8a837a", line: "#e6e2dc", active: "#f1efea", tint: null },
  sepia: { label: "羊皮纸", bg: "#f1e8d7", fg: "#3f3427", muted: "#94866f", line: "#ddd0b9", active: "#e7dcc6", tint: "#f1e8d7" },
  night: { label: "夜间", bg: "#191919", fg: "#e5e5e5", muted: "#8b8b8b", line: "#333333", active: "#262626", tint: null },
};

export const LINE_HEIGHTS: Record<LineHeight, number | null> = {
  book: null,
  compact: 1.5,
  normal: 1.75,
  loose: 2.05,
};

export const LINE_HEIGHT_LABELS: Record<LineHeight, string> = {
  book: "跟随书籍",
  compact: "紧凑",
  normal: "标准",
  loose: "宽松",
};

export const FONT_STACKS: Record<FontFamily, string | null> = {
  book: null,
  serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", STSong, SimSun, serif',
  sans: '"PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", "Noto Sans SC", "Source Han Sans SC", sans-serif',
};

export const FONT_LABELS: Record<FontFamily, string> = {
  book: "跟随书籍",
  serif: "宋体",
  sans: "黑体",
};

const BASE_FONT_PX = 17;

export function fontPx(fontSize: number): number {
  return Math.round(BASE_FONT_PX * fontSize) / 100;
}

/** CSS variables for the active theme, set on the reader surface. */
export function paletteVars(theme: ReaderTheme): Record<string, string> {
  const p = THEMES[theme];
  return {
    "--reader-bg": p.bg,
    "--reader-fg": p.fg,
    "--reader-muted": p.muted,
    "--reader-line": p.line,
    "--reader-active": p.active,
  };
}

/**
 * Background for a rendered page (EPUB/PDF). Tinted themes paint white and
 * multiply the tint on top; the rest use the theme background directly.
 */
export function pageSurfaceStyle(theme: ReaderTheme): CSSProperties {
  return { background: THEMES[theme].tint ? "#ffffff" : THEMES[theme].bg, isolation: "isolate" };
}

/**
 * Stylesheet injected into every EPUB chapter. Publisher sizes are normalized
 * to rem first (see normalizeCss), so the root font size drives all text.
 */
export function epubThemeCss(s: ReaderSettings): string {
  const lineHeight = LINE_HEIGHTS[s.lineHeight];
  const font = FONT_STACKS[s.fontFamily];
  const night = s.theme === "night";
  return [
    `html{font-size:${fontPx(s.fontSize)}px !important;-webkit-text-size-adjust:100%;text-size-adjust:100%;touch-action:manipulation;overscroll-behavior:none${night ? ";filter:invert(0.9) hue-rotate(180deg);background-color:#fff" : ""}}`,
    // Night: the root is painted opaque white and inverted along with the
    // content (transparent pixels would come out of the filter as white), while
    // a background on <body> would escape the filter as the canvas background.
    night ? "body{margin:0 !important;padding:0 !important;background-color:transparent !important}" : "body{margin:0 !important;padding:0 !important}",
    // night: undo the page inversion for images (invert keeps hues sane)
    night ? "img,svg,video,canvas,picture{filter:hue-rotate(180deg) invert(1) contrast(1.25)}" : "",
    lineHeight
      ? `body{line-height:${lineHeight} !important}p,li,dd,dt,blockquote,div,td,th,figcaption{line-height:inherit !important}`
      : "",
    font ? `body,p,li,dd,dt,blockquote,td,th,figcaption,div,span,a{font-family:${font} !important}` : "",
    "img{max-width:100% !important;height:auto !important}",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Rewrites absolute font sizes and line heights (px/pt) into rem against a
 * 16px authoring base. Afterwards the injected root font size scales the whole
 * book, whether it was authored in em, percent or pixels.
 */
export function normalizeCss(css: string): string {
  return css
    .replace(/(font(?:-size)?\s*:\s*)(\d*\.?\d+)(px|pt)\b/gi, (_, lead: string, size: string, unit: string) => {
      const px = parseFloat(size) * (unit.toLowerCase() === "pt" ? 4 / 3 : 1);
      return `${lead}${round4(px / 16)}rem`;
    })
    .replace(/(line-height\s*:\s*)(\d*\.?\d+)(px|pt)\b/gi, (_, lead: string, size: string, unit: string) => {
      const px = parseFloat(size) * (unit.toLowerCase() === "pt" ? 4 / 3 : 1);
      return `${lead}${round4(px / 16)}rem`;
    });
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
