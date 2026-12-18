"use client";
import { passageRange } from "./passages";

import { useEffect, useRef } from "react";
import type { Contents, Rendition } from "epubjs";

import type { EpubSource } from "@/lib/client/epub-source";
import { epubThemeCss } from "@/lib/client/reader-theme";
import { isInteractiveTarget, keyToZone, TapTracker } from "@/components/reader/interaction";
import type { ReaderProps } from "@/components/reader/types";

const STYLE_ID = "readers-style";

interface Relocated {
  atEnd?: boolean;
  start?: { index: number; cfi: string; displayed?: { page: number; total: number } };
}

/** Paginated EPUB (epub.js) fed by the range loader. Progress is an EpubCFI. */
export function EpubReader(props: ReaderProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const ctrlRef = useRef<{ applyTheme: () => void; relayout: () => void } | null>(null);
  const prevReflow = useRef<string | null>(null);
  // values read from async callbacks and event handlers only (never during render)
  const live = useRef(props);
  useEffect(() => {
    live.current = props;
  });

  const { theme, fontSize, lineHeight, fontFamily } = props.settings;
  const reflowKey = `${fontSize}|${lineHeight}|${fontFamily}`;

  // settings changed on a book that is already open
  useEffect(() => {
    if (!ctrlRef.current) return;
    ctrlRef.current.applyTheme();
    const prev = prevReflow.current;
    prevReflow.current = reflowKey;
    if (prev !== null && prev !== reflowKey) ctrlRef.current.relayout();
  }, [theme, reflowKey]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let source: EpubSource | null = null;
    let rendition: Rendition | null = null;
    let lastCfi: string | null = null;
    let relayoutTimer: ReturnType<typeof setTimeout> | undefined;
    let prefetchTimer: ReturnType<typeof setTimeout> | undefined;
    const tracker = new TapTracker();

    const applyTheme = () => {
      const css = epubThemeCss(live.current.settings);
      source?.setTheme(css);
      const contents = rendition?.getContents() as unknown as Contents[] | undefined;
      for (const c of contents ?? []) {
        const style = c.document.getElementById(STYLE_ID);
        if (style) {
          if (style.textContent !== css) style.textContent = css;
        } else {
          void c.addStylesheetCss(css, "readers");
        }
      }
    };
    // reflow moved the text: go back to the page that holds where the reader was
    const relayout = () => {
      clearTimeout(relayoutTimer);
      relayoutTimer = setTimeout(() => {
        if (lastCfi && rendition) void rendition.display(lastCfi).catch(() => {});
      }, 180);
    };
    ctrlRef.current = { applyTheme, relayout };

    /** Last TOC entry at or before a spine index; the first entry of the current chapter wins ties. */
    const tocIndexAt = (index: number): number => {
      const src = source;
      if (!src) return -1;
      let found = -1;
      for (let i = 0; i < src.toc.length; i++) {
        if (src.toc[i].index > index) break;
        if (found < 0 || src.toc[found].index !== index) found = i;
      }
      return found;
    };

    const report = (loc: Relocated) => {
      const start = loc.start;
      const src = source;
      if (!start || !src) return;
      lastCfi = start.cfi;
      const total = Math.max(1, src.spineLength);
      const pages = start.displayed?.total ?? 1;
      const page = start.displayed?.page ?? 1;
      const atEnd = loc.atEnd || (start.displayed && start.index === total - 1 && page >= pages);
      const percent = atEnd ? 1 : Math.max(0, (start.index + (page - 1) / Math.max(1, pages)) / total);
      const tocIndex = tocIndexAt(start.index);
      const chapter = src.toc[tocIndex]?.title ?? "";
      live.current.onProgress({ cfi: start.cfi }, percent, chapter);
      live.current.onStatus({
        percent,
        fraction: percent,
        chapter,
        page: pages > 1 ? `${page} / ${pages}` : "",
        tocIndex,
      });
      clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(() => void src.prefetch(start.index + 1), 400);
    };

    (async () => {
      const { EpubSource } = await import("@/lib/client/epub-source");
      const src = await EpubSource.open(live.current.url, live.current.renewUrl);
      if (disposed) {
        src.destroy();
        return;
      }
      source = src;
      applyTheme();
      const r = src.book.renderTo(host, {
        width: "100%",
        height: "100%",
        spread: "none",
        flow: "paginated",
        // page margins come from the host column; "gap" is supported but missing from the types
        gap: 0,
        minSpreadWidth: 0,
      } as Parameters<typeof src.book.renderTo>[1]);
      rendition = r;

      r.on("relocated", report);
      // a chapter cached earlier still carries the theme of its time
      r.on("rendered", () => {
        applyTheme();
        for(const c of r.getContents() as unknown as Contents[]){
          c.document.body.dataset.unit=String(c.sectionIndex);
          c.document.defaultView?.frameElement?.setAttribute("data-epub-unit",String(c.sectionIndex));
        }
      });
      r.on("loaderror", () => live.current.onNotice("本章加载失败"));
      r.on("displayError", () => live.current.onNotice("本章加载失败"));

      // A chapter's iframe is as wide as all its pages side by side and page
      // turns scroll the container around it, so event coordinates carry that
      // offset: positions are mapped onto what is visible of the iframe.
      // `view` comes from the event: a Touch carries coordinates but no window.
      const visiblePoint = (view: Window | null, p: { clientX: number; clientY: number }) => {
        const frameRect = (view?.frameElement as HTMLElement | null)?.getBoundingClientRect();
        const hostRect = host.getBoundingClientRect();
        const origin = frameRect ?? hostRect;
        return {
          x: origin.left + p.clientX - hostRect.left,
          y: origin.top + p.clientY - hostRect.top,
        };
      };
      // touch taps are followed by synthesized mouse events: handle a tap once
      let ignoreMouseUntil = 0;

      r.on("mousedown", (e: MouseEvent) => {
        if (performance.now() < ignoreMouseUntil) return;
        const p = visiblePoint(e.view, e);
        tracker.start(p.x, p.y);
      });
      r.on("touchstart", (e: TouchEvent) => {
        const t = e.touches[0];
        if (!t) return;
        const p = visiblePoint(e.view, t);
        tracker.start(p.x, p.y);
      });
      r.on("touchend", (e: TouchEvent) => {
        ignoreMouseUntil = performance.now() + 700;
        const t = e.changedTouches[0];
        if (!t) return;
        const p = visiblePoint(e.view, t);
        const zone = tracker.swipe(p.x, p.y) ?? tracker.tap(p.x, p.y, host.clientWidth);
        if (zone) live.current.onTap(zone);
      });
      r.on("click", (e: MouseEvent) => {
        if (e.defaultPrevented || e.button !== 0 || performance.now() < ignoreMouseUntil) return;
        if (isInteractiveTarget(e.target)) return;
        const p = visiblePoint(e.view, e);
        const zone = tracker.tap(p.x, p.y, host.clientWidth);
        if (zone) live.current.onTap(zone);
      });
      // focus sits inside the chapter iframe after a click, so keys arrive there
      r.on("keydown", (e: KeyboardEvent) => {
        if (isInteractiveTarget(e.target)) return;
        const zone = keyToZone(e.key);
        if (zone) {
          e.preventDefault();
          live.current.onTap(zone);
        }
      });

      live.current.onReady(
        {
          units: src.spineLength,
          async readUnit(index){
            const section=src.book.spine.get(index);
            const doc=await src.book.load(section.url) as Document;
            return (doc.body ?? doc.querySelector("body"))?.textContent ?? "";
          },
          async reveal(anchor){
            if("cfi" in anchor) await r.display(anchor.cfi);
            if("unit" in anchor){
              await r.display(src.book.spine.get(anchor.unit).href);
              const c=(r.getContents() as unknown as Contents[]).find(c=>c.sectionIndex===anchor.unit);
              const range=c && passageRange(c.document.body,anchor);
              if(!range || !c)throw new Error("无法定位选中文字");
              if(range.getBoundingClientRect().left>=0 && range.getBoundingClientRect().right<=host.clientWidth)return;
              range.collapse(true);
              await r.display(c.cfiFromRange(range));
            }
          },
          next: () => void r.next().catch(() => {}),
          prev: () => void r.prev().catch(() => {}),
          goTo: (fraction) => {
            const index = Math.min(src.spineLength - 1, Math.max(0, Math.floor(fraction * src.spineLength)));
            const section = src.book.spine.get(index);
            if (section) void r.display(section.href).catch(() => {});
          },
          jumpToc: (entry) => {
            const section = src.book.spine.get(entry.index);
            if (section) {
              const target = entry.fragment ? `${section.href}#${entry.fragment}` : section.href;
              void r.display(target).catch(() => {});
            }
          },
        },
        src.toc,
      );

      const saved = live.current.initial.cfi;
      if (saved) await r.display(saved).catch(() => r.display());
      else await r.display();
    })().catch((err: unknown) => {
      if (!disposed) live.current.onError(err instanceof Error ? err.message : "EPUB 打开失败");
    });

    return () => {
      disposed = true;
      clearTimeout(relayoutTimer);
      clearTimeout(prefetchTimer);
      ctrlRef.current = null;
      rendition?.destroy();
      source?.destroy();
    };
    // opened once per url; everything else is read through `live`
  }, [props.url]);

  return (
    // a normal block, so the host column's padding frames the pages (absolute positioning would ignore it)
    <div ref={hostRef} className="h-full w-full" />
  );
}
