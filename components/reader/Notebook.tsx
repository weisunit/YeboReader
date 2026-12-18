"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { Anchor, Annotation, Locator, Passage } from "@/drizzle/schema";
import { api } from "@/lib/client/api";
import type { ReaderApi } from "./types";
import { matches, passageRange, selectionAt } from "./passages";
import { CloseIcon } from "./icons";

export type Tab = "全文搜索" | "书签" | "划线" | "笔记";
type Draft = { id?: string; anchor: Anchor; label: string; note: string };
type Hit = Passage & { excerpt: string };
type Props = {
  localMarks?: Annotation[];
  bookId: string;
  format: string;
  reader: RefObject<ReaderApi | null>;
  position: RefObject<Locator | null>;
  label: string;
  tab: Tab | null;
  open: (tab: Tab | null) => void;
  notice: (msg: string) => void;
};

const highlightCss =
  "::highlight(readers-mark){background-color:rgba(247,187,37,.45);text-decoration:underline #d69b04} ::highlight(readers-match){background-color:rgba(54,196,170,.55)}";

function usePassages(marks: Annotation[], match: Passage | null) {
  const [selection, setSelection] = useState<Passage | null>(null);
  useEffect(() => {
    const main = document.querySelector(".reader-surface main");
    if (!main) return;
    const docs = new Set<Document>();
    const changed = (e: Event) => setSelection(selectionAt(e.currentTarget as Document));
    function detach(doc: Document) {
      doc.removeEventListener("selectionchange", changed);
      const win = doc.defaultView as (Window & typeof globalThis) | null;
      win?.CSS?.highlights?.delete("readers-mark");
      win?.CSS?.highlights?.delete("readers-match");
      docs.delete(doc);
    }
    function paint() {
      if (!main) return;
      const roots = new Map<Document, Element[]>([
        [document, Array.from(main.querySelectorAll("[data-unit]"))],
      ]);
      for (const frame of main.querySelectorAll<HTMLIFrameElement>("iframe[data-epub-unit]")) {
        const doc = frame.contentDocument;
        if (doc?.body) roots.set(doc, [doc.body]);
      }
      for (const doc of docs) if (!roots.has(doc)) detach(doc);
      for (const [doc, units] of roots) {
        if (!docs.has(doc)) {
          docs.add(doc);
          doc.addEventListener("selectionchange", changed);
          if (!doc.getElementById("readers-highlight-style")) {
            const style = doc.createElement("style");
            style.id = "readers-highlight-style";
            style.textContent = highlightCss;
            doc.head.appendChild(style);
          }
        }
        const win = doc.defaultView as (Window & typeof globalThis) | null;
        if (!win?.CSS?.highlights || !win.Highlight) continue;
        const saved = new win.Highlight(),
          active = new win.Highlight();
        const byIndex = new Map(units.map((el) => [Number(el.getAttribute("data-unit")), el]));
        function add(p: Passage, h: Highlight) {
          const el = byIndex.get(p.unit);
          const range = el && passageRange(el, p);
          if (range) h.add(range);
        }
        for (const { anchor } of marks) if ("unit" in anchor) add(anchor, saved);
        if (match) add(match, active);
        win.CSS.highlights.set("readers-mark", saved);
        win.CSS.highlights.set("readers-match", active);
      }
    }
    const observer = new MutationObserver(paint);
    observer.observe(main, { subtree: true, childList: true, attributeFilter: ["data-epub-unit"] });
    paint();
    return () => {
      observer.disconnect();
      for (const doc of docs) detach(doc);
    };
  }, [marks, match]);
  return {
    selection,
    clear: () => {
      setSelection(null);
      document.getSelection()?.removeAllRanges();
      for (const frame of document.querySelectorAll<HTMLIFrameElement>("iframe[data-epub-unit]"))
        frame.contentDocument?.getSelection()?.removeAllRanges();
    },
  };
}

export function Notebook({ localMarks, bookId, format, reader, position, label, tab, open, notice }: Props) {
  const url = "/api/books/" + bookId + "/annotations";
  const [marks, setMarks] = useState<Annotation[]>(localMarks ?? []);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [limit, setLimit] = useState(50);
  const [progress, setProgress] = useState("");
  const [match, setMatch] = useState<Passage | null>(null);
  const [scanning, setScanning] = useState(false);
  const task = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const { selection, clear } = usePassages(marks, match);
  useEffect(() => {
    if (localMarks) return () => task.current?.abort();
    const ctrl = new AbortController();
    api<Annotation[]>(url, { signal: ctrl.signal })
      .then((rows) => {
        if (!ctrl.signal.aborted) {
          setMarks(rows);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError("标注加载失败，请刷新重试");
      });
    return () => {
      ctrl.abort();
      task.current?.abort();
    };
  }, [url, localMarks]);
  useEffect(() => {
    if (tab) dialog.current?.showModal();
    else dialog.current?.close();
  }, [tab]);
  function close() {
    if (busy) return;
    if (
      draft &&
      draft.note !== (marks.find((m) => m.id === draft.id)?.note ?? "") &&
      !window.confirm("放弃尚未保存的笔记？")
    )
      return;
    task.current?.abort();
    setScanning(false);
    setDraft(null);
    open(null);
  }
  async function change(method: "POST" | "PATCH" | "DELETE", item: Draft) {
    if (busy || !loaded) return;
    if (
      method === "POST" &&
      marks.some(
        (m) =>
          JSON.stringify(m.anchor, Object.keys(m.anchor).sort()) ===
            JSON.stringify(item.anchor, Object.keys(item.anchor).sort()) && m.note === item.note,
      )
    ) {
      setError("该位置已有相同记录");
      if (!tab) notice("该位置已有相同记录");
      return;
    }
    if (method === "DELETE" && !window.confirm("删除这条记录和关联笔记？")) return;
    setBusy(true);
    setError("");
    try {
      const row = await api<Annotation>(url, { method, body: JSON.stringify(item) });
      setMarks((old) =>
        method === "DELETE"
          ? old.filter((x) => x.id !== row.id)
          : method === "POST"
            ? [row, ...old]
            : old.map((x) => (x.id === row.id ? row : x)),
      );
      setDraft(null);
      clear();
      setMatch(null);
      if (!tab) notice("划线已保存");
    } catch (e) {
      const message = e instanceof Error ? e.message : "操作失败";
      setError(message);
      if (!tab) notice(message);
    } finally {
      setBusy(false);
    }
  }
  async function jump(anchor: Anchor, searchHit = false) {
    const engine = reader.current;
    if (!engine) return;
    close();
    clear();
    setMatch(searchHit && "unit" in anchor ? anchor : null);
    try {
      await engine.reveal(anchor);
    } catch {
      notice("定位失败，请重新打开书籍后重试");
    }
  }
  async function search() {
    const engine = reader.current;
    const term = query.trim();
    if (!engine || !term) return;
    task.current?.abort();
    const ctrl = new AbortController();
    task.current = ctrl;
    setScanning(true);
    setProgress("正在搜索…");
    setHits([]);
    setLimit(50);
    setMatch(null);
    let skipped = 0,
      found = 0,
      hasText = false;
    const results: Hit[] = [];
    for (let unit = 0; unit < engine.units; unit++) {
      if (ctrl.signal.aborted) return;
      try {
        const text = await engine.readUnit(unit);
        if (ctrl.signal.aborted) return;
        if (text.trim()) hasText = true;
        const batch = matches(text, term, unit, 2000 - results.length);
        found += batch.count;
        results.push(...batch.hits);
      } catch {
        skipped++;
      }
      if (ctrl.signal.aborted) return;
      if (unit % 10 === 0 || unit === engine.units - 1) {
        setHits([...results]);
        setProgress(
          `已查 ${unit + 1} / ${engine.units} · ${found} 处${found > 2000 ? "（仅显示前 2000 处）" : ""}${skipped ? " · " + skipped + " 处加载失败" : ""}`,
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    if (ctrl.signal.aborted) return;
    if (!hasText && !skipped) setProgress("没有可搜索的文字。扫描图片暂不支持识别。");
    setScanning(false);
  }
  const rows = marks.filter((m) =>
    tab === "笔记" ? m.note : tab === "划线" ? "unit" in m.anchor : !("unit" in m.anchor),
  );
  const selectionLabel = format === "pdf" && selection ? "第 " + (selection.unit + 1) + " 页" : label;
  const tooLong = selection && selection.quote.length > 4000;
  return (
    <>
      {selection && !localMarks && !tab && (
        <div className="selection-bar" onMouseDown={(e) => e.preventDefault()}>
          {tooLong ? (
            "最多选择 4000 字"
          ) : !loaded ? (
            "标注暂不可用"
          ) : (
            <>
              <button
                disabled={busy}
                onClick={() => void change("POST", { anchor: selection, label: selectionLabel, note: "" })}
              >
                划线
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  setDraft({ anchor: selection, label: selectionLabel, note: "" });
                  open("笔记");
                  clear();
                }}
              >
                写笔记
              </button>
            </>
          )}
          <button aria-label="取消选择" onClick={clear}>
            ×
          </button>
        </div>
      )}
      <dialog
        className="reader-notebook"
        ref={dialog}
        aria-label="阅读工具"
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <div className="flex items-center justify-between gap-2">
          {(["全文搜索", "书签", "划线", "笔记"] as const).map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              disabled={busy || !!draft}
              onClick={() => {
                if (t !== "全文搜索") {
                  task.current?.abort();
                  setScanning(false);
                }
                open(t);
              }}
            >
              {t}
            </button>
          ))}
          <button aria-label="关闭阅读工具" onClick={close}>
            <CloseIcon />
          </button>
        </div>
        {error && (
          <p role="alert" className="py-2 text-red-500">
            {error}
          </p>
        )}
        {draft ? (
          <form
            className="space-y-3 pt-5"
            onSubmit={(e) => {
              e.preventDefault();
              void change(draft.id ? "PATCH" : "POST", draft);
            }}
          >
            <p>{draft.label}</p>
            {"unit" in draft.anchor && (
              <blockquote className="line-clamp-5 border-l-2 border-amber-400 pl-3 opacity-80">
                {draft.anchor.quote}
              </blockquote>
            )}
            <textarea
              placeholder="写下想法…"
              aria-label="笔记内容"
              rows={7}
              maxLength={10000}
              value={draft.note}
              onChange={(e) => setDraft({ ...draft, note: e.target.value })}
            />
            <div className="flex justify-end gap-4">
              <button type="button" disabled={busy} onClick={() => setDraft(null)}>
                取消
              </button>
              <button className="ink-action" disabled={busy || (!draft.id && !draft.note.trim())}>
                保存笔记
              </button>
            </div>
          </form>
        ) : tab === "全文搜索" ? (
          <>
            <form
              className="my-4 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void search();
              }}
            >
              <input
                type="search"
                aria-label="搜索正文"
                placeholder="输入书中关键词"
                maxLength={120}
                value={query}
                onChange={(e) => {
                  task.current?.abort();
                  setScanning(false);
                  setQuery(e.target.value);
                  setHits([]);
                  setProgress("");
                }}
              />
              {scanning ? (
                <button
                  type="button"
                  onClick={() => {
                    task.current?.abort();
                    setScanning(false);
                  }}
                >
                  停止
                </button>
              ) : (
                <button className="ink-action" disabled={!query.trim()}>
                  搜索
                </button>
              )}
            </form>
            <p className="text-xs opacity-70">{progress || "在本机逐段搜索全书，大文件可能需要一些时间。"}</p>
            {hits.slice(0, limit).map((hit) => (
              <button
                className="note-row"
                key={hit.unit + "-" + hit.start}
                onClick={() => void jump(hit, true)}
              >
                <small>
                  第 {hit.unit + 1} {format === "pdf" ? "页" : format === "epub" ? "节" : "段"}
                </small>
                <span>
                  {hit.excerpt.slice(0, Math.min(28, hit.start))}
                  <mark>{hit.quote}</mark>
                  {hit.excerpt.slice(Math.min(28, hit.start) + hit.quote.length)}
                </span>
              </button>
            ))}
            {hits.length > limit && <button onClick={() => setLimit(limit + 50)}>显示更多</button>}
          </>
        ) : (
          <>
            {localMarks ? (
              <p className="my-4 text-sm opacity-70">离线副本仅显示保存时的标注，编辑请前往在线书架。</p>
            ) : (
              tab !== "划线" && (
                <button
                  className="ink-action my-4 w-full"
                  disabled={busy || !loaded}
                  onClick={() => {
                    if (!position.current) return;
                    const item = { anchor: position.current, label, note: "" };
                    if (tab === "书签") void change("POST", item);
                    else setDraft(item);
                  }}
                >
                  {tab === "书签" ? "＋ 添加当前位置书签" : "＋ 写位置笔记"}
                </button>
              )
            )}
            {!rows.length && (
              <p className="my-6 text-center opacity-70">
                {!localMarks && tab === "划线" ? "在正文中选中文字即可划线或写笔记" : "暂无记录"}
              </p>
            )}
            {rows.map((m) => (
              <div className="note-row" key={m.id}>
                <button className="w-full text-left" onClick={() => void jump(m.anchor)}>
                  <small>{m.label}</small>
                  {"unit" in m.anchor && (
                    <blockquote className="my-2 border-l-2 border-amber-400 pl-3">
                      {m.anchor.quote}
                    </blockquote>
                  )}
                  {m.note && <p className="whitespace-pre-wrap">{m.note}</p>}
                </button>
                <div className="flex justify-between text-xs opacity-80">
                  <span>{new Date(m.createdAt).toLocaleDateString()}</span>
                  <div className={localMarks ? "hidden" : "flex gap-4"}>
                    <button disabled={busy} onClick={() => setDraft(m)}>
                      {m.note ? "编辑笔记" : "写笔记"}
                    </button>
                    <button disabled={busy} onClick={() => void change("DELETE", m)}>
                      删除
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </>
        )}
      </dialog>
    </>
  );
}
