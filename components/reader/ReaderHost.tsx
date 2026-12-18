"use client";

import { Notebook, type Tab } from "./Notebook";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { cachedFile } from "@/lib/client/offline";
import type { Annotation } from "@/drizzle/schema";
import { api } from "@/lib/client/api";
import { ProgressSyncer, type SyncState } from "@/lib/client/progress-sync";
import {
  FONT_LABELS,
  LINE_HEIGHT_LABELS,
  paletteVars,
  pageSurfaceStyle,
  THEMES,
} from "@/lib/client/reader-theme";
import type { TxtEncoding } from "@/lib/client/txt";
import type { Chapter, Locator } from "@/drizzle/schema";
import { EpubReader } from "@/components/reader/EpubReader";
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  RetryIcon,
  TocIcon,
} from "@/components/reader/icons";
import { isInteractiveTarget, keyToZone } from "@/components/reader/interaction";
import { PdfReader } from "@/components/reader/PdfReader";
import { TxtReader } from "@/components/reader/TxtReader";
import type {
  FontFamily,
  LineHeight,
  ReaderApi,
  ReaderSettings,
  ReaderStatus,
  ReaderTheme,
  TapZone,
  TocEntry,
} from "@/components/reader/types";

export interface HostBook {
  id: string;
  title: string;
  format: "epub" | "pdf" | "txt";
  encoding: string | null;
  chapters: Chapter[] | null;
}

const SETTINGS_KEY = "readers:settings";
const MIN_FONT = 60;
const MAX_FONT = 200;
const FONT_STEP = 10;
const EMPTY_INITIAL = {};

const ICON_BTN =
  "flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-(--reader-active) active:bg-(--reader-active)";
const BACK_BTN =
  "flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-2.5 text-sm transition-colors hover:bg-(--reader-active) sm:px-3";
const SMALL_BTN =
  "flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-(--reader-muted) transition-colors hover:bg-(--reader-active) hover:text-(--reader-fg) active:bg-(--reader-active)";

/** Mouse clicks must not leave focus on a button: Space/Enter are page turns here. */
const noFocus = (e: React.MouseEvent) => e.preventDefault();

export function ReaderHost({
  book,
  initialProgress,
  localMarks,
}: {
  localMarks?: Annotation[];
  book: HostBook;
  initialProgress: { revision: string; locator: Locator; percent: number } | null;
}) {
  // null until the saved preferences have been read from localStorage
  const [loaded, setLoaded] = useState<ReaderSettings | null>(null);
  const settings = loaded ?? DEFAULT_SETTINGS;
  const ready = loaded !== null;
  const [url, setUrl] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [chrome, setChrome] = useState(true);
  const [tools, setTools] = useState<Tab | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [status, setStatus] = useState<ReaderStatus | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const apiRef = useRef<ReaderApi | null>(null);
  const tocListRef = useRef<HTMLUListElement>(null);

  const local = !!localMarks;
  const router = useRouter();
  const [sync, setSync] = useState<SyncState | null>(null);
  const [restored, setRestored] = useState<Locator>();
  const syncer = useMemo(
    () => new ProgressSyncer(book.id, initialProgress?.revision ?? null, setSync),
    [book.id, initialProgress?.revision],
  );

  useEffect(() => {
    // hydrating persisted prefs after mount: SSR-safe
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoaded(loadSettings());
    setRestored(syncer.start());
    return () => syncer.dispose();
  }, [syncer]);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // private mode: settings just won't persist
    }
    document.documentElement.style.colorScheme = settings.theme === "night" ? "dark" : "light";
  }, [settings, ready]);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    cachedFile(book.id)
      .catch(() => null)
      .then((blob) => {
        if (cancelled) return { url: "" };
        if (blob) {
          objectUrl = URL.createObjectURL(blob);
          return { url: objectUrl };
        }
        if (local) throw new Error("本机副本不可用，请重新下载");
        return api<{ url: string }>(`/api/file/${book.id}`);
      })
      .then((data) => {
        if (!cancelled) setUrl(data.url);
      })
      .catch((err: Error) => {
        if (err.message.includes("unauthorized")) {
          // session expired mid-read: full reload re-runs the proxy auth gate
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.href = `/login?next=/read/${book.id}`;
          return;
        }
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [book.id, attempt, local]);

  const renewUrl = useCallback(
    async () => (await api<{ url: string }>(`/api/file/${book.id}`)).url,
    [book.id],
  );

  const handleZone = useCallback((zone: TapZone) => {
    if (zone === "center") setChrome((v) => !v);
    else if (zone === "right") apiRef.current?.next();
    else apiRef.current?.prev();
  }, []);

  const onReady = useCallback((readerApi: ReaderApi, entries: TocEntry[]) => {
    apiRef.current = readerApi;
    setToc(entries);
  }, []);

  const lastPosition = useRef<Locator | null>(null);
  const onProgress = useCallback(
    (locator: Locator, percent: number, label: string) => {
      lastPosition.current = locator;
      syncer.update(locator, percent, label);
    },
    [syncer],
  );

  const onError = useCallback((message: string) => setError(message), []);

  const onNotice = useCallback((message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(null), 2600);
  }, []);

  // keyboard navigation (desktop), wherever the focus is in the app shell
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        setTocOpen(false);
        setSettingsOpen(false);
        return;
      }
      if (tools || tocOpen || settingsOpen || isInteractiveTarget(e.target)) return;
      const zone = keyToZone(e.key, book.format === "pdf");
      if (!zone) return;
      e.preventDefault();
      handleZone(zone);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tools, tocOpen, settingsOpen, handleZone, book.format]);

  // keep the current chapter visible when the drawer opens
  useEffect(() => {
    if (!tocOpen) return;
    tocListRef.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [tocOpen]);

  // a retry starts from a clean slate and fetches a fresh signed URL
  const retry = () => {
    setError(null);
    if (lastPosition.current) setRestored(lastPosition.current);
    setStatus(null);
    setToc([]);
    setUrl(null);
    setAttempt((n) => n + 1);
  };

  const patch = (changes: Partial<ReaderSettings>) =>
    setLoaded((s) => ({ ...(s ?? DEFAULT_SETTINGS), ...changes }));
  const changeFont = (delta: number) =>
    setLoaded((s) => {
      const current = s ?? DEFAULT_SETTINGS;
      return { ...current, fontSize: clamp(current.fontSize + delta, MIN_FONT, MAX_FONT) };
    });

  const theme = settings.theme;
  const tint = THEMES[theme].tint;
  const isTxt = book.format === "txt";
  const isPdf = book.format === "pdf";
  const measured = isTxt || book.format === "epub";
  const fraction = drag ?? status?.fraction ?? 0;
  const loading = ready && !error && !status;

  const readerProps = {
    settings,
    initial: restored ?? toInitial(initialProgress),
    onTap: handleZone,
    onNotice,
    onError,
    onProgress,
    onStatus: setStatus,
    onReady,
    renewUrl,
  };

  return (
    <div
      className="reader-surface fixed inset-0 z-50 flex flex-col"
      style={{
        ...paletteVars(theme),
        // transparent until the saved theme is known: the page paints the early background
        background: ready ? "var(--reader-bg)" : "transparent",
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <header
        className={`grid h-12 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center px-2 transition-opacity duration-200 sm:px-3 ${
          chrome ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <div className="flex items-center">
          <Link
            href={local ? "/offline" : "/"}
            prefetch={false}
            onNavigate={(event) => {
              event.preventDefault();
              void Promise.race([syncer.flush(), new Promise((resolve) => setTimeout(resolve, 1500))]).then(
                () =>
                  local || !navigator.onLine
                    ? window.location.assign(new URL("/offline", location.origin))
                    : router.push("/"),
              );
            }}
            onMouseDown={noFocus}
            className={BACK_BTN}
            aria-label="返回书架"
          >
            <ArrowLeftIcon />
            <span className="hidden sm:inline">书架</span>
          </Link>
        </div>
        <h1 className="min-w-0 truncate px-2 text-center text-sm font-medium opacity-80" title={book.title}>
          {book.title}
        </h1>
        <div className="flex items-center justify-end">
          <button
            className={ICON_BTN}
            disabled={!status}
            aria-label="全文搜索"
            onClick={() => setTools("全文搜索")}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <circle cx="10" cy="10" r="7" />
              <path d="m15 15 6 6" />
            </svg>
          </button>
          <button
            className={ICON_BTN}
            disabled={!status}
            aria-label="书签与笔记"
            onClick={() => setTools("书签")}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 4q0-1 1-1h12q1 0 1 1v17l-7-5-7 5z" />
            </svg>
          </button>
          {toc.length > 0 && (
            <button
              type="button"
              onMouseDown={noFocus}
              onClick={() => setTocOpen(true)}
              className={ICON_BTN}
              aria-label="目录"
            >
              <TocIcon />
            </button>
          )}
          <button
            type="button"
            onMouseDown={noFocus}
            onClick={() => setSettingsOpen(true)}
            className={`${ICON_BTN} font-serif text-[17px] font-semibold`}
            aria-label="阅读设置"
          >
            Aa
          </button>
        </div>
      </header>

      <main className="relative min-h-0 flex-1">
        <div className="flex h-full justify-center">
          <button
            type="button"
            aria-label="上一页"
            onMouseDown={noFocus}
            onClick={() => apiRef.current?.prev()}
            className="hidden cursor-pointer justify-end pr-2 text-(--reader-muted) transition-colors hover:text-(--reader-fg) md:flex md:flex-1"
          >
            <ChevronLeftIcon className="h-6 w-6 self-center opacity-60" />
          </button>

          <section
            className={`relative h-full w-full min-w-0 ${measured ? "md:max-w-[42rem]" : ""}`}
            style={isTxt ? undefined : pageSurfaceStyle(theme)}
          >
            <div
              className={book.format === "epub" ? "h-full px-5 pb-2 pt-3 sm:px-8 sm:pb-3 sm:pt-4" : "h-full"}
            >
              {ready && url && (
                <>
                  {book.format === "epub" && <EpubReader key={attempt} url={url} {...readerProps} />}
                  {book.format === "pdf" && (
                    <PdfReader
                      onPdfScale={(pdfScale) => patch({ pdfScale })}
                      key={attempt}
                      url={url}
                      {...readerProps}
                    />
                  )}
                  {book.format === "txt" && (
                    <TxtReader
                      key={attempt}
                      {...readerProps}
                      url={url}
                      encoding={(book.encoding || "utf-8") as TxtEncoding}
                      chapters={book.chapters ?? []}
                    />
                  )}
                </>
              )}
            </div>
            {!isTxt && tint && (
              <div
                className="pointer-events-none absolute inset-0 z-10"
                style={{ background: tint, mixBlendMode: "multiply" }}
              />
            )}
          </section>

          <button
            type="button"
            aria-label="下一页"
            onMouseDown={noFocus}
            onClick={() => apiRef.current?.next()}
            className="hidden cursor-pointer justify-start pl-2 text-(--reader-muted) transition-colors hover:text-(--reader-fg) md:flex md:flex-1"
          >
            <ChevronRightIcon className="h-6 w-6 self-center opacity-60" />
          </button>
        </div>

        {loading && (
          <div
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4"
            style={{ background: "var(--reader-bg)" }}
          >
            <span className="reader-spinner" />
            <p className="text-sm text-(--reader-muted)">正在打开…</p>
          </div>
        )}

        {error && (
          <div
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 px-8 text-center"
            style={{ background: "var(--reader-bg)" }}
          >
            <p className="max-w-md text-sm">{error}</p>
            <div className="flex gap-2">
              <button type="button" onClick={retry} className={`${PRIMARY_BTN} flex items-center gap-2`}>
                <RetryIcon className="h-4 w-4" />
                重试
              </button>
              <Link href={local ? "/offline" : "/"} className={SECONDARY_BTN}>
                返回书架
              </Link>
            </div>
          </div>
        )}
      </main>

      <footer
        className={`h-[52px] shrink-0 px-2 transition-opacity duration-200 sm:px-3 ${
          chrome ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <div className="flex h-full items-center gap-1">
          <button
            type="button"
            onMouseDown={noFocus}
            onClick={() => apiRef.current?.prev()}
            className={SMALL_BTN}
            aria-label="上一页"
          >
            <ChevronLeftIcon className="h-[18px] w-[18px]" />
          </button>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <input
              type="range"
              className="reader-range"
              min={0}
              max={1000}
              value={Math.round(fraction * 1000)}
              aria-label="阅读进度"
              onChange={(e) => setDrag(Number(e.target.value) / 1000)}
              onPointerUp={commitDrag}
              onKeyUp={commitDrag}
            />
            <div className="flex items-center gap-3 text-xs text-(--reader-muted)">
              <span className="min-w-0 flex-1 truncate">
                {status?.chapter || (isPdf ? "PDF" : book.title)}
              </span>
              {sync && (
                <button
                  type="button"
                  className="shrink-0 text-[11px] text-(--reader-muted)"
                  onClick={() =>
                    sync === "conflict"
                      ? window.location.assign(new URL("/read/" + book.id, location.origin))
                      : void syncer.flush()
                  }
                  title={sync === "conflict" ? "其他设备已更新进度，点击加载云端位置" : "同步阅读进度"}
                >
                  {
                    { pending: "待同步", saved: "已同步", offline: "待联网同步", conflict: "加载云端进度" }[
                      sync
                    ]
                  }
                </button>
              )}
              {status?.page && <span className="shrink-0 tabular-nums">{status.page}</span>}
              <span className="w-9 shrink-0 text-right tabular-nums">{Math.round(fraction * 100)}%</span>
            </div>
          </div>
          <button
            type="button"
            onMouseDown={noFocus}
            onClick={() => apiRef.current?.next()}
            className={SMALL_BTN}
            aria-label="下一页"
          >
            <ChevronRightIcon className="h-[18px] w-[18px]" />
          </button>
        </div>
      </footer>

      <Notebook
        localMarks={localMarks}
        key={book.id}
        bookId={book.id}
        format={book.format}
        reader={apiRef}
        position={lastPosition}
        label={[status?.chapter || book.title, status?.page, Math.round((status?.percent ?? 0) * 100) + "%"]
          .filter(Boolean)
          .join(" · ")}
        tab={tools}
        open={setTools}
        notice={onNotice}
      />
      {notice && (
        <div className="pointer-events-none absolute bottom-16 left-1/2 z-40 -translate-x-1/2 rounded-full bg-black/75 px-3 py-1.5 text-xs text-white">
          {notice}
        </div>
      )}

      {tocOpen && (
        <div
          className="absolute inset-0 z-40 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="目录"
        >
          <button
            type="button"
            aria-label="关闭目录"
            className="absolute inset-0 cursor-default bg-black/40"
            onClick={() => setTocOpen(false)}
          />
          <aside
            className="reader-scroll relative h-full w-[85vw] max-w-[22rem] overflow-y-auto py-2 shadow-xl"
            style={{ background: "var(--reader-bg)" }}
          >
            <div className="mb-1 flex items-center justify-between pl-4 pr-2">
              <h2 className="text-sm font-semibold">目录</h2>
              <button
                type="button"
                className={ICON_BTN}
                aria-label="关闭目录"
                onClick={() => setTocOpen(false)}
              >
                <CloseIcon />
              </button>
            </div>
            <ul ref={tocListRef}>
              {toc.map((entry, i) => (
                <li key={i} className="toc-row">
                  <button
                    type="button"
                    onClick={() => {
                      apiRef.current?.jumpToc(entry);
                      setTocOpen(false);
                    }}
                    aria-current={i === status?.tocIndex}
                    className="toc-link"
                    style={{ paddingLeft: 16 + Math.min(entry.depth - 1, 4) * 16 }}
                    title={entry.title}
                  >
                    {entry.title}
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      )}

      {settingsOpen && (
        <div
          className="absolute inset-0 z-40 flex items-end justify-center sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="阅读设置"
        >
          <button
            type="button"
            aria-label="关闭设置"
            className="absolute inset-0 cursor-default bg-black/40"
            onClick={() => setSettingsOpen(false)}
          />
          <div className="reader-scroll relative max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-(--reader-bg) p-5 pb-6 text-(--reader-fg) shadow-xl sm:rounded-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold">阅读设置</h2>
              <button
                type="button"
                className={SMALL_BTN}
                aria-label="关闭设置"
                onClick={() => setSettingsOpen(false)}
              >
                <CloseIcon />
              </button>
            </div>

            {isPdf ? (
              <SettingRow label="页面倍率">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className={STEP_BTN}
                    disabled={settings.pdfScale <= 100}
                    aria-label="缩小页面"
                    onClick={() => patch({ pdfScale: Math.max(100, settings.pdfScale - 25) })}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="w-14 text-center text-sm tabular-nums"
                    aria-label="重置倍率"
                    onClick={() => patch({ pdfScale: 100 })}
                  >
                    {settings.pdfScale}%
                  </button>
                  <button
                    type="button"
                    className={STEP_BTN}
                    disabled={settings.pdfScale >= 300}
                    aria-label="放大页面"
                    onClick={() => patch({ pdfScale: Math.min(300, settings.pdfScale + 25) })}
                  >
                    +
                  </button>
                </div>
              </SettingRow>
            ) : (
              <SettingRow label="字号">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => changeFont(-FONT_STEP)}
                    disabled={settings.fontSize <= MIN_FONT}
                    aria-label="减小字号"
                    className={STEP_BTN}
                  >
                    A−
                  </button>
                  <span className="w-12 text-center text-sm tabular-nums">{settings.fontSize}%</span>
                  <button
                    type="button"
                    onClick={() => changeFont(FONT_STEP)}
                    disabled={settings.fontSize >= MAX_FONT}
                    aria-label="增大字号"
                    className={STEP_BTN}
                  >
                    A+
                  </button>
                </div>
              </SettingRow>
            )}

            {!isPdf && (
              <>
                <SettingRow label="行距">
                  <Segmented
                    value={settings.lineHeight}
                    onChange={(lineHeight) => patch({ lineHeight })}
                    options={(Object.keys(LINE_HEIGHT_LABELS) as LineHeight[]).map((v) => ({
                      value: v,
                      label: LINE_HEIGHT_LABELS[v],
                    }))}
                  />
                </SettingRow>
                <SettingRow label="字体">
                  <Segmented
                    value={settings.fontFamily}
                    onChange={(fontFamily) => patch({ fontFamily })}
                    options={(Object.keys(FONT_LABELS) as FontFamily[]).map((v) => ({
                      value: v,
                      label: FONT_LABELS[v],
                    }))}
                  />
                </SettingRow>
              </>
            )}

            {isPdf && (
              <SettingRow label="缩放">
                <Segmented
                  value={settings.pdfZoom}
                  onChange={(pdfZoom) => patch({ pdfZoom, pdfScale: 100 })}
                  options={[
                    { value: "width", label: "适应宽度" },
                    { value: "page", label: "整页" },
                  ]}
                />
              </SettingRow>
            )}

            <SettingRow label="主题">
              <div className="flex gap-4">
                {(Object.keys(THEMES) as ReaderTheme[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => patch({ theme: key })}
                    aria-pressed={key === theme}
                    className="flex cursor-pointer flex-col items-center gap-1.5"
                  >
                    <span
                      className="flex h-10 w-10 items-center justify-center rounded-full border font-serif text-sm"
                      style={{
                        background: THEMES[key].bg,
                        color: THEMES[key].fg,
                        borderColor: key === theme ? "var(--reader-fg)" : "var(--reader-line)",
                        boxShadow: key === theme ? "0 0 0 2px var(--reader-bg)" : undefined,
                      }}
                    >
                      Aa
                    </span>
                    <span className="text-xs">{THEMES[key].label}</span>
                  </button>
                ))}
              </div>
            </SettingRow>
          </div>
        </div>
      )}
    </div>
  );

  function commitDrag() {
    if (drag === null) return;
    apiRef.current?.goTo(drag);
    setDrag(null);
  }
}

const PRIMARY_BTN =
  "cursor-pointer rounded-lg bg-(--reader-fg) px-4 py-2 text-sm font-medium text-(--reader-bg) transition-opacity hover:opacity-80";
const SECONDARY_BTN =
  "rounded-lg border border-(--reader-line) px-4 py-2 text-sm transition-colors hover:bg-(--reader-active)";
const STEP_BTN =
  "h-9 w-11 cursor-pointer rounded-lg border border-(--reader-line) text-sm transition-colors hover:bg-(--reader-active) disabled:cursor-default disabled:opacity-30";

function SettingRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-(--reader-line) py-4 last:border-b-0">
      <span className="shrink-0 text-sm text-(--reader-muted)">{label}</span>
      {children}
    </div>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-1 rounded-lg bg-(--reader-active) p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          aria-pressed={option.value === value}
          className={`h-8 cursor-pointer rounded-md px-3 text-sm transition-colors ${
            option.value === value
              ? "bg-(--reader-bg) font-medium shadow-sm"
              : "text-(--reader-muted) hover:text-(--reader-fg)"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const DEFAULT_SETTINGS: ReaderSettings = {
  theme: "paper",
  fontSize: 100,
  lineHeight: "book",
  fontFamily: "book",
  pdfZoom: "width",
  pdfScale: 100,
};

function loadSettings(): ReaderSettings {
  const defaults: ReaderSettings = {
    ...DEFAULT_SETTINGS,
    // a whole A4 page at desktop size reads fine; phones need the width
    pdfZoom: window.matchMedia("(min-width: 768px)").matches ? "page" : "width",
  };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    let saved: Partial<ReaderSettings> | null = raw ? (JSON.parse(raw) as Partial<ReaderSettings>) : null;
    if (!saved) {
      // settings written by the first build: theme and font size as separate keys
      const theme = localStorage.getItem("readers:theme") as ReaderTheme | null;
      const fontSize = Number(localStorage.getItem("readers:font"));
      saved = { theme: theme ?? undefined, fontSize: fontSize || undefined };
    }
    return {
      theme: saved.theme && saved.theme in THEMES ? saved.theme : defaults.theme,
      fontSize:
        typeof saved.fontSize === "number" && Number.isFinite(saved.fontSize)
          ? clamp(Math.round(saved.fontSize), MIN_FONT, MAX_FONT)
          : defaults.fontSize,
      lineHeight: isKeyOf(LINE_HEIGHT_LABELS, saved.lineHeight)
        ? (saved.lineHeight as LineHeight)
        : defaults.lineHeight,
      fontFamily: isKeyOf(FONT_LABELS, saved.fontFamily)
        ? (saved.fontFamily as FontFamily)
        : defaults.fontFamily,
      pdfScale: typeof saved.pdfScale === "number" ? clamp(saved.pdfScale, 100, 300) : 100,
      pdfZoom: saved.pdfZoom === "page" || saved.pdfZoom === "width" ? saved.pdfZoom : defaults.pdfZoom,
    };
  } catch {
    return defaults;
  }
}

function isKeyOf(table: object, key: unknown): boolean {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(table, key);
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Flattens the stored locator union into the readers' initial-position props. */
function toInitial(p: { locator: Locator; percent: number } | null) {
  if (!p) return EMPTY_INITIAL;
  const loc = p.locator;
  if ("cfi" in loc) return { cfi: loc.cfi };
  if ("page" in loc) return { page: loc.page, fraction: loc.fraction };
  return { chapter: loc.chapter, offset: loc.offset };
}
