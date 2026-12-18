"use client";
import { centerPassage } from "./passages";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { FONT_STACKS, LINE_HEIGHTS, fontPx } from "@/lib/client/reader-theme";
import { chaptersToCharSpans, decodeText, type TxtEncoding } from "@/lib/client/txt";
import { isInteractiveTarget, TapTracker } from "@/components/reader/interaction";
import type { ReaderProps, TocEntry } from "@/components/reader/types";
import type { Chapter } from "@/drizzle/schema";

interface Block {
  /** Rendered as a heading above the block. */
  title: string | null;
  /** Listed in the TOC. */
  toc: string | null;
  /** Char offsets into the full text. */
  start: number;
  end: number;
  /** Paragraph breaks inside the block, for height estimates. */
  breaks: number;
}

/** Chapters longer than this are sliced, so one block never holds a whole book. */
const MAX_BLOCK_CHARS = 20000;
const VISIBLE_EVENT = "readers-txt-visible";
const DEFAULT_LINE_HEIGHT = 1.8;

/**
 * TXT reader: the whole file is fetched, chapters (the stored index, or
 * paragraph-bounded slices for unstructured books) are rendered lazily in a
 * scrolling column. Unrendered blocks reserve an estimated height; measured
 * heights replace estimates without moving what is on screen.
 * Progress is {chapter: block index, offset: char offset}.
 */
export function TxtReader({
  encoding,
  chapters,
  ...props
}: ReaderProps & { encoding: TxtEncoding; chapters: Chapter[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const tracker = useRef(new TapTracker()).current;
  // values read from async callbacks and event handlers only (never during render)
  const live = useRef({ ...props, encoding, chapters });
  useEffect(() => {
    live.current = { ...props, encoding, chapters };
  });

  const { fontSize, lineHeight, fontFamily } = props.settings;
  const size = fontPx(fontSize);
  const leading = LINE_HEIGHTS[lineHeight] ?? DEFAULT_LINE_HEIGHT;
  const font = fontFamily === "book" ? "var(--font-serif)" : (FONT_STACKS[fontFamily] ?? undefined);

  const [data, setData] = useState<{ text: string; blocks: Block[] } | null>(null);
  const [textWidth, setTextWidth] = useState(0);
  const measured = useRef<number[]>([]);
  const tops = useRef<number[]>([]);
  const pending = useRef(new Map<number, number>());
  const frame = useRef(0);
  const observer = useRef<IntersectionObserver | null>(null);
  const restore = useRef<{ index: number; offset: number } | null>(null);

  const estimate = useCallback(
    (block: Block): number => {
      // CJK characters are square; Latin text wraps sooner, estimates only need to be close
      const perLine = Math.max(8, Math.floor(textWidth / size));
      const chars = block.end - block.start;
      const lines = Math.ceil((chars + block.breaks * perLine * 0.5) / perLine) + block.breaks;
      return Math.round(
        lines * size * leading + block.breaks * size * 0.6 + (block.title ? size * 5.5 : 0),
      );
    },
    [textWidth, size, leading],
  );

  const heightOf = useCallback(
    (index: number): number => {
      const block = data?.blocks[index];
      return measured.current[index] ?? (block ? estimate(block) : 0);
    },
    [data, estimate],
  );

  const recomputeTops = useCallback(() => {
    const blocks = data?.blocks ?? [];
    const out = new Array<number>(blocks.length);
    let y = 0;
    for (let i = 0; i < blocks.length; i++) {
      out[i] = y;
      y += heightOf(i);
    }
    tops.current = out;
  }, [data, heightOf]);

  // one shared observer keeps thousands of blocks cheap
  const register = useCallback((el: HTMLElement, onVisible: () => void): (() => void) => {
    let io = observer.current;
    if (!io) {
      io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.dispatchEvent(new Event(VISIBLE_EVENT));
              io?.unobserve(entry.target);
            }
          }
        },
        { root: scrollRef.current, rootMargin: "1500px 0px" },
      );
      observer.current = io;
    }
    el.addEventListener(VISIBLE_EVENT, onVisible, { once: true });
    io.observe(el);
    return () => {
      el.removeEventListener(VISIBLE_EVENT, onVisible);
      observer.current?.unobserve(el);
    };
  }, []);

  const latestScroll = useRef<(index:number, offset:number, smooth:boolean)=>void>(()=>{});
  const scrollToBlock = useCallback(
    (index: number, offset: number, smooth: boolean) => {
      const el = scrollRef.current;
      const block = data?.blocks[index];
      if (!el || !block) return;
      const ratio = Math.min(1, Math.max(0, (offset - block.start) / Math.max(1, block.end - block.start)));
      el.scrollTo({ top: (tops.current[index] ?? 0) + ratio * heightOf(index), behavior: smooth ? "smooth" : "auto" });
    },
    [data, heightOf],
  );

  useLayoutEffect(()=>{latestScroll.current=scrollToBlock},[scrollToBlock]);

  // measured heights arrive once per frame: apply them together so the
  // viewport content does not shift when blocks above it change size
  const onMeasure = useCallback(
    (index: number, height: number) => {
      if (measured.current[index] === height) return;
      pending.current.set(index, height);
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        const el = scrollRef.current;
        const blocks = data?.blocks;
        if (!el || !blocks) return;
        const items = [...pending.current.entries()].sort((a, b) => a[0] - b[0]);
        pending.current.clear();
        let shift = 0;
        for (const [i, h] of items) {
          const before = heightOf(i);
          if ((tops.current[i] ?? 0) + shift < el.scrollTop) {
            // the block starts above the viewport: keep its content where it was
            el.scrollTop += h - before;
            shift += h - before;
          }
          measured.current[i] = h;
        }
        recomputeTops();
        const target = restore.current;
        if (target && measured.current[target.index] !== undefined) {
          // the restore target has its real height now: land exactly
          restore.current = null;
          scrollToBlock(target.index, target.offset, false);
        }
      });
    },
    [data, heightOf, recomputeTops, scrollToBlock],
  );

  // load once per url
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch(props.url);
      if (!res.ok) throw new Error(`文件读取失败（HTTP ${res.status}）`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (cancelled) return;
      const text = decodeText(buf, encoding);
      const blocks = buildBlocks(text, chapters, buf, encoding);
      measured.current = new Array<number>(blocks.length); // holes = not measured yet
      setData({ text, blocks });

      const toc: TocEntry[] = [];
      blocks.forEach((b, i) => {
        if (b.toc) toc.push({ title: b.toc, depth: 1, index: i });
      });
      const saved = live.current.initial;
      if (saved.chapter != null && blocks[saved.chapter]) {
        restore.current = { index: saved.chapter, offset: saved.offset ?? 0 };
      }
      live.current.onReady(
        {
          units: blocks.length,
          async readUnit(index){
            const block=blocks[index];
            const ps=splitParagraphs(text.slice(block.start,block.end));
            if(block.title && ps[0]!==block.title)ps.unshift(block.title);
            return ps.join("");
          },
          async reveal(anchor){
            if("chapter" in anchor)latestScroll.current(anchor.chapter,anchor.offset,false);
            if("unit" in anchor && scrollRef.current){
              latestScroll.current(anchor.unit,0,false);
              await centerPassage(scrollRef.current,anchor);
            }
          },
          next: () => scrollRef.current?.scrollBy({ top: scrollRef.current.clientHeight * 0.9, behavior: "smooth" }),
          prev: () => scrollRef.current?.scrollBy({ top: -scrollRef.current.clientHeight * 0.9, behavior: "smooth" }),
          goTo: (fraction) => {
            const el = scrollRef.current;
            if (el) el.scrollTo({ top: fraction * (el.scrollHeight - el.clientHeight) });
          },
          jumpToc: (entry) => latestScroll.current(entry.index, 0, true),
        },
        toc,
      );
      const target = restore.current;
      if (target) requestAnimationFrame(() => latestScroll.current(target.index, target.offset, false));
    })().catch((err: unknown) => {
      if (!cancelled) live.current.onError(err instanceof Error ? err.message : "TXT 打开失败");
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame.current);
      observer.current?.disconnect();
      observer.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loaded once per url; everything else is read through `live`
  }, [props.url]);

  // column width drives the estimates
  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setTextWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    recomputeTops();
  }, [recomputeTops]);

  // scroll tracking → progress
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !data) return;
    const { blocks, text } = data;
    let raf = 0;
    const emit = () => {
      raf = 0;
      const y = el.scrollTop + 4;
      let index = 0;
      for (let i = 0; i < blocks.length; i++) {
        if ((tops.current[i] ?? 0) <= y) index = i;
        else break;
      }
      const block = blocks[index];
      if (!block) return;
      const ratio = Math.min(1, Math.max(0, (y - (tops.current[index] ?? 0)) / Math.max(1, heightOf(index))));
      const offset = block.start + Math.floor(ratio * (block.end - block.start));
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      const percent = atEnd ? 1 : Math.min(1, Math.max(0, offset / text.length));
      // nearest chapter heading at or above the viewport
      let title = "";
      let tocIndex = -1;
      for (let i = 0; i <= index; i++) {
        if (blocks[i].toc) {
          title = blocks[i].toc as string;
          tocIndex++;
        }
      }
      live.current.onProgress({ chapter: index, offset }, percent, title);
      live.current.onStatus({ percent, fraction: percent, chapter: title, page: "", tocIndex });
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(emit);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll(); // first position, before the user scrolls
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [data, heightOf]);

  return (
    <div
      ref={scrollRef}
      className="reader-scroll h-full w-full overflow-y-auto"
      onPointerDown={(e) => tracker.start(e.clientX, e.clientY)}
      onClick={(e) => {
        if (isInteractiveTarget(e.target)) return;
        const zone = tracker.tap(e.clientX, e.clientY, e.currentTarget.clientWidth);
        if (zone) props.onTap(zone);
      }}
    >
      <div
        ref={innerRef}
        className="mx-auto w-full max-w-[42rem] px-5 pb-8 pt-4 sm:px-8"
        style={{ fontSize: size, lineHeight: leading, fontFamily: font }}
      >
        {data?.blocks.map((block, i) => (
          <TxtBlock
            key={i}
            index={i}
            block={block}
            text={data.text}
            placeholder={estimate(block)}
            register={register}
            onMeasure={onMeasure}
          />
        ))}
      </div>
    </div>
  );
}

const TxtBlock = memo(function TxtBlock({
  index,
  block,
  text,
  placeholder,
  register,
  onMeasure,
}: {
  index: number;
  block: Block;
  text: string;
  placeholder: number;
  register: (el: HTMLElement, onVisible: () => void) => () => void;
  onMeasure: (index: number, height: number) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    return register(el, () => setVisible(true));
  }, [visible, register]);

  // re-measured whenever the column width or the typography (hence the estimate) changes
  useLayoutEffect(() => {
    const el = ref.current;
    if (visible && el) onMeasure(index, el.getBoundingClientRect().height);
  }, [visible, index, placeholder, onMeasure]);

  const paragraphs = useMemo(
    () => (visible ? splitParagraphs(text.slice(block.start, block.end)) : null),
    [visible, text, block],
  );
  // the chapter title is the first line of its block
  const body = paragraphs && block.title && paragraphs[0] === block.title ? paragraphs.slice(1) : paragraphs;

  return (
    <section data-unit={index} ref={ref} className="txt-block" style={visible ? undefined : { height: placeholder }}>
      {block.title && visible && <h2 className="txt-title">{block.title}</h2>}
      {body?.map((p, i) => (
        <p key={i} className="txt-p">
          {p}
        </p>
      ))}
    </section>
  );
});

function splitParagraphs(chunk: string): string[] {
  const out: string[] = [];
  for (const line of chunk.split("\n")) {
    const p = line.trim();
    if (p) out.push(p);
  }
  return out;
}

function countBreaks(text: string, start: number, end: number): number {
  let n = 0;
  for (let i = start; i < end; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

interface Span {
  title: string | null;
  toc: string | null;
  start: number;
  end: number;
}

function buildBlocks(text: string, chapters: Chapter[], buf: Uint8Array, enc: TxtEncoding): Block[] {
  const spans: Span[] = [];
  if (chapters.length >= 2) {
    const found = chaptersToCharSpans(chapters, buf, enc);
    // whatever precedes the first detected chapter would otherwise be lost
    if (found.length > 0 && found[0].charStart > 0) {
      spans.push({ title: null, toc: "开篇", start: 0, end: found[0].charStart });
    }
    for (const s of found) spans.push({ title: s.title, toc: s.title, start: s.charStart, end: s.charEnd });
  } else {
    for (const s of pseudoSpans(text)) spans.push({ title: null, toc: null, start: s.charStart, end: s.charEnd });
  }

  const blocks: Block[] = [];
  for (const span of spans) {
    let start = span.start;
    let first = true;
    while (start < span.end) {
      let end = Math.min(span.end, start + MAX_BLOCK_CHARS);
      if (end < span.end) {
        const nl = text.lastIndexOf("\n", end);
        if (nl > start + MAX_BLOCK_CHARS / 2) end = nl + 1;
      }
      blocks.push({
        title: first ? span.title : null,
        toc: first ? span.toc : null,
        start,
        end,
        breaks: countBreaks(text, start, end),
      });
      start = end;
      first = false;
    }
  }
  return blocks;
}

/** Books without a chapter index: blocks split at line boundaries. */
function pseudoSpans(text: string): { charStart: number; charEnd: number }[] {
  const out: { charStart: number; charEnd: number }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + 4000);
    if (end < text.length) {
      const nl = text.indexOf("\n", end);
      if (nl > start + 2000) end = nl + 1;
    }
    out.push({ charStart: start, charEnd: end });
    start = end;
  }
  return out;
}
