import type { Locator, Anchor } from "@/drizzle/schema";

export type ReaderTheme = "paper" | "sepia" | "night";
export type LineHeight = "book" | "compact" | "normal" | "loose";
export type FontFamily = "book" | "serif" | "sans";
export type PdfZoom = "width" | "page";

export interface ReaderSettings {
  theme: ReaderTheme;
  /** Base font size in percent (100 = default). */
  fontSize: number;
  lineHeight: LineHeight;
  fontFamily: FontFamily;
  pdfZoom: PdfZoom;
  pdfScale: number;
}

/** One TOC row. `index` targets a reader-specific position: spine index (EPUB), page (PDF) or block (TXT). */
export interface TocEntry {
  title: string;
  /** Nesting level, 1-based. */
  depth: number;
  index: number;
  /** In-document anchor, for links into the middle of an EPUB chapter. */
  fragment?: string;
}

/** Imperative controls the host chrome drives via keyboard / tap zones / slider. */
export interface ReaderApi {
  units: number;
  readUnit(index: number): Promise<string>;
  reveal(anchor: Anchor): Promise<void>;
  next(): void;
  prev(): void;
  /** Jumps to a position within the whole book, 0..1. */
  goTo(fraction: number): void;
  jumpToc(entry: TocEntry): void;
}

/** What the host chrome displays (position, page counter, slider). */
export interface ReaderStatus {
  /** 0..1 through the whole book. */
  percent: number;
  /** Position for the slider; equals percent unless the reader knows better. */
  fraction: number;
  /** Current chapter / page label, shown in the bottom bar. */
  chapter: string;
  page: string;
  /** Index into the TOC given to onReady, for highlighting; -1 when there is none. */
  tocIndex: number;
}

export type TapZone = "left" | "center" | "right";

export interface ReaderProps {
  url: string;
  settings: ReaderSettings;
  initial: { cfi?: string; page?: number; fraction?: number; chapter?: number; offset?: number };
  /** Fresh signed file URL when the current one expires. */
  renewUrl: () => Promise<string>;
  onPdfScale?: (scale: number) => void;
  onTap: (zone: TapZone) => void;
  /** Non-fatal problem (a failed chapter, an expired link…). */
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onProgress: (locator: Locator, percent: number, label: string) => void;
  onStatus: (status: ReaderStatus) => void;
  onReady: (api: ReaderApi, toc: TocEntry[]) => void;
}
