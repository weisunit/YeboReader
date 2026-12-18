"use client";

import { centerPassage } from "./passages";
import { useEffect, useRef } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";

import { isInteractiveTarget, TapTracker } from "@/components/reader/interaction";
import type { PdfZoom, ReaderApi, ReaderProps, TocEntry } from "@/components/reader/types";

const MAX_PAGE_WIDTH = 1100;
/** Canvases kept in memory at once (each is a full-resolution page). */
const MAX_RENDERED = 8;
const RENDER_CONCURRENCY = 2;
/** Cap on backing-store pixels per page, whatever the device pixel ratio. */
const PIXEL_BUDGET = 8e6;

type Pdfjs = typeof import("pdfjs-dist");

interface RenderedPage {
  canvas: HTMLCanvasElement;
  task: { cancel(): void } | null;
}

/**
 * PDF via pdf.js with HTTP-Range loading and a continuous, virtualized page
 * column: only pages near the viewport are rendered, in a small bounded pool.
 * Progress is the page number.
 */
export function PdfReader(props: ReaderProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const ctrlRef = useRef<PdfPages | null>(null);
  // values read from async callbacks and event handlers only (never during render)
  const live = useRef(props);
  useEffect(() => {
    live.current = props;
  });

  const { pdfZoom, pdfScale, theme } = props.settings;

  useEffect(() => {
    const scroll = scrollRef.current;
    const list = listRef.current;
    if (!scroll || !list) return;
    let disposed = false;
    let task: PDFDocumentLoadingTask | null = null;
    let pages: PdfPages | null = null;
    let toc: TocEntry[] = [];

    (async () => {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
      task = pdfjs.getDocument({ url: live.current.url, disableAutoFetch: true });
      const doc = await task.promise;
      if (disposed) return;
      const total = doc.numPages;

      pages = new PdfPages(
        scroll,
        list,
        doc,
        pdfjs,
        (index, fraction, atEnd) => {
          const percent = atEnd ? 1 : Math.min(1, Math.max(0, (index + fraction) / total));
          let tocIndex = -1;
          for (let i = 0; i < toc.length; i++) {
            // Bookmark order need not match page order.
            if (toc[i].index <= index && toc[i].index >= (toc[tocIndex]?.index ?? -1)) tocIndex = i;
          }
          live.current.onProgress(
            { page: index + 1, fraction },
            percent,
            toc[tocIndex]?.title || `第 ${index + 1} 页`,
          );
          live.current.onStatus({
            percent,
            fraction: percent,
            chapter: toc[tocIndex]?.title ?? "",
            page: `${index + 1} / ${total}`,
            tocIndex,
          });
        },
        () => {
          if (!disposed) live.current.onError("无法载入 PDF 页面，请重试以重新连接");
        },
      );
      ctrlRef.current = pages;
      const first = await doc.getPage(1);
      if (disposed) return;
      const base = first.getViewport({ scale: 1 });
      pages.build(total, base.height / base.width);
      pages.layout(live.current.settings.pdfZoom, live.current.settings.pdfScale);

      const api: ReaderApi = {
        units: total,
        async readUnit(index) {
          const content=await (await doc.getPage(index+1)).getTextContent();
          return content.items.map(item=>"str" in item ? item.str : "").join("");
        },
        async reveal(anchor){
          if ("page" in anchor) pages?.goTo(anchor.page-1,false,anchor.fraction);
          if ("unit" in anchor) {
            pages?.goTo(anchor.unit,false);
            await centerPassage(scroll,anchor);
          }
        },
        next: () => pages?.step(1),
        prev: () => pages?.step(-1),
        goTo: (fraction) => pages?.goTo(Math.min(total - 1, Math.floor(fraction * total)), false),
        jumpToc: (entry) => pages?.goTo(entry.index, true),
      };
      live.current.onReady(api, []);
      const saved = live.current.initial.page;
      if (saved) pages.goTo(Math.min(total, saved) - 1, false, live.current.initial.fraction);
      pages.report();

      toc = await readOutline(doc);
      if (!disposed && toc.length > 0) {
        live.current.onReady(api, toc);
        pages.report();
      }
    })().catch((err: unknown) => {
      if (!disposed) live.current.onError(err instanceof Error ? err.message : "PDF 打开失败");
    });

    const onScroll = () => pages?.report();
    scroll.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      disposed = true;
      scroll.removeEventListener("scroll", onScroll);
      ctrlRef.current = null;
      pages?.destroy();
      void task?.destroy();
    };
    // opened once per url; everything else is read through `live`
  }, [props.url]);

  // zoom mode / theme
  useEffect(() => {
    ctrlRef.current?.layout(pdfZoom, pdfScale);
  }, [pdfZoom, pdfScale]);

  // window and orientation changes
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(
        () => ctrlRef.current?.layout(live.current.settings.pdfZoom, live.current.settings.pdfScale),
        120,
      );
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      clearTimeout(timer);
    };
  }, []);

  // Let the browser pan one finger, then render once at the final pinch scale.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let start = 0;
    let ratio = 1;
    const distance = (touches: TouchList) =>
      Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
    const begin = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      start = distance(e.touches);
      ratio = 1;
    };
    const move = (e: TouchEvent) => {
      if (!start || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      ratio = distance(e.touches) / start;
    };
    const finish = () => {
      if (start && Math.abs(1 - ratio) > 0.04) {
        live.current.onPdfScale?.(
          Math.max(100, Math.min(300, Math.round(live.current.settings.pdfScale * ratio))),
        );
      }
      start = 0;
    };
    el.addEventListener("touchstart", begin);
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", finish);
    return () => {
      el.removeEventListener("touchstart", begin);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", finish);
    };
  }, []);

  const tracker = useRef(new TapTracker()).current;
  return (
    <div
      ref={scrollRef}
      className="reader-scroll h-full w-full overflow-auto [touch-action:pan-x_pan-y]"
      onPointerDown={(e) => tracker.start(e.clientX, e.clientY)}
      onClick={(e) => {
        if (isInteractiveTarget(e.target)) return;
        const zone = tracker.tap(e.clientX, e.clientY, e.currentTarget.clientWidth);
        if (zone) props.onTap(zone);
      }}
    >
      <div ref={listRef} className={`mx-auto w-fit pb-6 pt-4 ${theme === "night" ? "pdf-night" : ""}`} />
    </div>
  );
}

/**
 * Owns the page slots and the render pool. Slots exist for every page with a
 * stable size (estimated from the first page) so the scrollbar is truthful;
 * canvases come and go around the viewport.
 */
class PdfPages {
  private slots: HTMLDivElement[] = [];
  private ratios: (number | undefined)[] = [];
  private rendered = new Map<number, RenderedPage>();
  private active = new Set<number>();
  private queue: number[] = [];
  private running = 0;
  private observer: IntersectionObserver | null = null;
  private ratio = Math.SQRT2;
  private width = 0;
  private viewportHeight = 0;
  private disposed = false;

  constructor(
    private scroll: HTMLElement,
    private list: HTMLElement,
    private doc: PDFDocumentProxy,
    private pdfjs: Pdfjs,
    private onLocation: (index: number, fraction: number, atEnd: boolean) => void,
    private onPageError: () => void,
  ) {}

  build(count: number, ratio: number): void {
    this.ratio = ratio || Math.SQRT2;
    for (let i = 0; i < count; i++) {
      const slot = document.createElement("div");
      slot.className = "pdf-page";
      const label = document.createElement("span");
      label.className = "pdf-page-label";
      label.textContent = String(i + 1);
      slot.appendChild(label);
      this.list.appendChild(slot);
      this.slots.push(slot);
    }
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const index = this.slots.indexOf(entry.target as HTMLDivElement);
          if (index < 0) continue;
          if (entry.isIntersecting) {
            this.active.add(index);
            this.enqueue(index);
          } else {
            this.active.delete(index);
            this.drop(index);
          }
        }
      },
      { root: this.scroll, rootMargin: "50% 0px" },
    );
    for (const slot of this.slots) this.observer.observe(slot);
  }

  /** Sizes the slots for the current container; re-renders what is on screen. */
  layout(zoom: PdfZoom, scale: number): void {
    const style = getComputedStyle(this.scroll);
    const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const availWidth = this.scroll.clientWidth - padX;
    const availHeight = this.scroll.clientHeight - padY;
    let width = Math.min(availWidth, MAX_PAGE_WIDTH);
    if (zoom === "page") width = Math.min(width, availHeight / this.ratio - 24);
    width = Math.max(240, Math.floor((width * scale) / 100));

    if (!this.slots.length) return;
    this.viewportHeight = availHeight;
    if (this.width === width) {
      this.sizeSlot(this.slots.length - 1);
      return;
    }
    const anchor = this.width && this.scroll.scrollTop > 0 ? this.location() : null;
    this.width = width;
    for (let i = 0; i < this.slots.length; i++) this.sizeSlot(i);
    for (const index of [...this.rendered.keys()]) this.drop(index);
    for (const index of this.active) this.enqueue(index);
    if (anchor) {
      const [index, fraction] = anchor;
      const slot = this.slots[index];
      this.scroll.scrollTop = slot.offsetTop + fraction * slot.offsetHeight - 12;
    }
  }

  report(): void {
    if (!this.slots.length) return;
    const [index, fraction] = this.location();
    const slot = this.slots[index];
    const atEnd =
      index === this.slots.length - 1 &&
      slot.offsetTop + slot.offsetHeight <= this.scroll.scrollTop + this.scroll.clientHeight + 1;
    this.onLocation(index, fraction, atEnd);
  }

  goTo(index: number, smooth: boolean, fraction = 0): void {
    const slot = this.slots[index];
    if (!slot) return;
    this.scroll.scrollTo({
      top: slot.offsetTop + Math.max(4, fraction * slot.offsetHeight) - 12,
      behavior: smooth ? "smooth" : "auto",
    });
  }

  /** A page turn: by viewport while inside a tall page, then to the next page. */
  step(direction: 1 | -1): void {
    const el = this.scroll;
    const [index] = this.location();
    const slot = this.slots[index];
    if (!slot) return;
    if (direction > 0) {
      if (slot.offsetTop + slot.offsetHeight - el.scrollTop > el.clientHeight + 8) {
        el.scrollBy({ top: el.clientHeight * 0.9, behavior: "smooth" });
      } else if (index + 1 < this.slots.length) {
        this.goTo(index + 1, true);
      }
    } else if (el.scrollTop - slot.offsetTop > 40) {
      this.goTo(index, true);
    } else if (index > 0) {
      this.goTo(index - 1, true);
    }
  }

  destroy(): void {
    this.disposed = true;
    this.observer?.disconnect();
    for (const index of [...this.rendered.keys()]) this.drop(index);
    this.queue = [];
  }

  /* --------------------------- internals ---------------------------- */

  /** Index of the page under the top of the viewport, and how far into it. */
  private location(): [number, number] {
    const y = this.scroll.scrollTop + 12;
    let index = 0;
    let end = this.slots.length;
    while (index + 1 < end) {
      const mid = Math.floor((index + end) / 2);
      if (this.slots[mid].offsetTop <= y) index = mid;
      else end = mid;
    }
    const slot = this.slots[index];
    const fraction = slot ? Math.min(1, Math.max(0, (y - slot.offsetTop) / slot.offsetHeight)) : 0;
    return [index, y - slot.offsetTop <= 5 ? 0 : fraction];
  }

  private heightOf(index: number): number {
    return Math.round(this.width * (this.ratios[index] ?? this.ratio));
  }

  private sizeSlot(index: number): void {
    const slot = this.slots[index];
    const height = this.heightOf(index);
    slot.style.width = `${this.width}px`;
    slot.style.height = `${height}px`;
    // Even a short last page must be able to scroll to the reading position.
    if (index === this.slots.length - 1) {
      this.list.style.paddingBottom = `${Math.max(24, this.viewportHeight - height)}px`;
    }
  }

  private enqueue(index: number): void {
    if (this.rendered.has(index) || this.queue.includes(index)) return;
    this.queue.push(index);
    void this.pump();
  }

  private async pump(): Promise<void> {
    while (this.running < RENDER_CONCURRENCY && this.queue.length > 0) {
      const index = this.queue.shift() as number;
      if (!this.active.has(index) || this.rendered.has(index)) continue;
      this.running++;
      try {
        await this.render(index);
      } catch (err) {
        if (
          !this.disposed &&
          this.active.has(index) &&
          !(err instanceof Error && err.name === "RenderingCancelledException")
        ) {
          this.onPageError();
        }
      } finally {
        this.running--;
      }
    }
  }

  private async render(index: number): Promise<void> {
    const page = await this.doc.getPage(index + 1);
    if (this.disposed || !this.active.has(index)) return;
    const base = page.getViewport({ scale: 1 });
    const ratio = base.height / base.width;
    if (Math.abs(ratio - (this.ratios[index] ?? this.ratio)) / this.ratio > 0.01) {
      // this page has another shape than the first one: correct the column
      this.ratios[index] = ratio;
      this.sizeSlot(index);
    }
    const width = this.width;
    const height = this.heightOf(index);
    const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(PIXEL_BUDGET / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.className = "pdf-canvas";
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const entry: RenderedPage = { canvas, task: null };
    this.rendered.set(index, entry);
    const task = page.render({
      canvasContext: ctx,
      canvas,
      viewport: page.getViewport({ scale: (width / base.width) * dpr }),
    });
    entry.task = task;
    this.slots[index].prepend(canvas);
    await task.promise;
    entry.task = null;
    if (this.disposed || this.rendered.get(index) !== entry) return;
    this.trim();

    // selectable text on top of the canvas
    const layer = document.createElement("div");
    layer.className = "textLayer";
    layer.dataset.unit = String(index);
    layer.style.setProperty("--total-scale-factor", String(width / base.width));
    layer.style.width = `${width}px`;
    layer.style.height = `${height}px`;
    try {
      const textLayer = new this.pdfjs.TextLayer({
        textContentSource: await page.getTextContent(),
        container: layer,
        viewport: page.getViewport({ scale: width / base.width }),
      });
      await textLayer.render();
      if (!this.disposed && this.rendered.get(index) === entry) this.slots[index].appendChild(layer);
    } catch {
      // text layer is optional (scanned pages have none)
    }
  }

  private trim(): void {
    for (const index of this.rendered.keys()) {
      if (this.rendered.size <= MAX_RENDERED) break;
      if (this.active.has(index) && this.rendered.size <= MAX_RENDERED + 2) continue;
      this.drop(index);
    }
  }

  private drop(index: number): void {
    const entry = this.rendered.get(index);
    if (!entry) return;
    this.rendered.delete(index);
    entry.task?.cancel();
    entry.canvas.remove();
    const slot = this.slots[index];
    for (const el of Array.from(slot.children)) {
      if (el.classList.contains("textLayer")) el.remove();
    }
  }
}

/** PDF outline (bookmarks) → TOC entries pointing at page indexes. */
async function readOutline(doc: PDFDocumentProxy): Promise<TocEntry[]> {
  const out: TocEntry[] = [];
  let items: Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>;
  try {
    items = await doc.getOutline();
  } catch {
    return out;
  }
  const walk = async (list: typeof items, depth: number): Promise<void> => {
    for (const item of list ?? []) {
      if (!item.title) continue;
      try {
        const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
        const ref = Array.isArray(dest) ? dest[0] : null;
        if (ref) out.push({ title: item.title, depth, index: await doc.getPageIndex(ref) });
      } catch {
        // unreadable destination: skip this bookmark
      }
      if (item.items?.length) await walk(item.items, depth + 1);
    }
  };
  await walk(items, 1);
  return out;
}
