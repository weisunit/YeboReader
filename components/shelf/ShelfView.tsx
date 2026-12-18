"use client";
import { APP_NAME } from "@/lib/brand";
import { PART_SIZE } from "@/lib/transfers";
import { OfflineControls } from "./OfflineControls";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, DragEvent, FormEvent } from "react";

import { UploadIcon } from "@/components/reader/icons";
import { api } from "@/lib/client/api";
import { cleanTitle, authorFromFilename } from "@/lib/client/filename";
import { resizeToCoverDataUrl } from "@/lib/client/meta-extract";
import { uploadBook } from "@/lib/client/upload";

export interface ShelfItem {
  id: string;
  title: string;
  author: string | null;
  format: "epub" | "pdf" | "txt";
  status: string;
  fileSize: number;
  coverUrl: string | null;
  percent: number | null;
  filename: string | null;
  collection: string | null;
  favorite: boolean;
  label: string | null;
}

interface Job {
  name: string;
  status: "extracting" | "uploading" | "finalizing" | "done" | "error";
  message?: string;
}

const STATUS_LABEL: Record<Job["status"], string> = {
  extracting: "提取信息…",
  uploading: "上传中",
  finalizing: "入库…",
  done: "完成",
  error: "失败",
};

type ShelfQuery = { q: string; view: string; group: string; page: number };
interface ShelfProps {
  items: ShelfItem[];
  current: ShelfItem | null;
  groups: string[];
  total: number;
  pageSize: number;
  query: ShelfQuery;
}

const views = { "": "全部", reading: "在读", finished: "已读", favorite: "收藏", trash: "回收站" };

export function ShelfView({ items, current, groups, total, pageSize, query }: ShelfProps) {
  const [editing, setEditing] = useState<ShelfItem | null>(null);
  const trash = query.view === "trash";
  const href = (changes: Partial<ShelfQuery>) => {
    const { q, view, group, page } = { ...query, page: 1, ...changes };
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (view) params.set("view", view);
    if (group) params.set("group", group);
    if (page > 1) params.set("page", String(page));
    return "/" + (params.size ? "?" + params : "");
  };
  const router = useRouter();
  const [dragging, setDragging] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const runUploads = useCallback(
    async (files: File[]) => {
      const valid = files.filter((f) => /\.(epub|pdf|txt)$/i.test(f.name));
      if (valid.length === 0) return;
      setJobs(valid.map((f) => ({ name: f.name, status: "extracting" })));
      let changed = false;
      for (let i = 0; i < valid.length; i++) {
        const file = valid[i];
        try {
          await uploadBook(file, (status, message) => {
            setJobs((prev) => prev.map((j, k) => (k === i ? { ...j, status, message } : j)));
          });
          changed = true;
        } catch (err) {
          setJobs((prev) =>
            prev.map((j, k) =>
              k === i
                ? { ...j, status: "error", message: err instanceof Error ? err.message : "上传失败" }
                : j,
            ),
          );
        }
      }
      if (changed) router.refresh();
      setTimeout(() => setJobs([]), changed ? 3000 : 6000);
    },
    [router],
  );

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void runUploads(Array.from(e.dataTransfer.files));
  };

  const onPick = (e: FormEvent<HTMLInputElement>) => {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    void runUploads(files);
  };

  return (
    <div
      className="shelf min-h-dvh px-4 pb-16 pt-6 sm:px-8"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center gap-4 pb-6">
          <Link href="/" className="mr-auto flex items-center gap-2">
            <svg width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <rect width="32" height="32" rx="8" fill="var(--pine)" />
              <path
                d="M16 10Q12 7 7 9v14q5-2 9 1 4-3 9-1V9q-5-2-9 1v14"
                stroke="white"
                strokeWidth="1.7"
                strokeLinejoin="round"
              />
            </svg>
            <span className="whitespace-nowrap font-serif text-xl font-semibold tracking-tight sm:text-2xl">
              {APP_NAME}
            </span>
          </Link>
          <Link href="/storage" className="text-sm hover:underline">
            对象存储
          </Link>
          <a href="/offline" className="text-sm hover:underline">
            离线书库
          </a>
          <form
            action="/"
            key={query.q}
            className="shelf-search order-3 flex w-full items-center gap-2 rounded-full px-4 sm:order-none sm:w-72"
          >
            <button type="submit" aria-label="搜索" className="py-3">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth="2"
                fill="none"
                aria-hidden="true"
              >
                <circle cx="10" cy="10" r="7" />
                <path d="m15 15 7 7" />
              </svg>
            </button>
            <input
              name="q"
              type="search"
              maxLength={200}
              defaultValue={query.q}
              placeholder="搜索书名、作者或文件名"
              aria-label="搜索书架"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
            {query.view && <input type="hidden" name="view" value={query.view} />}
            {query.group && <input type="hidden" name="group" value={query.group} />}
            {query.q && (
              <a href={href({ q: "" })} aria-label="清除搜索">
                ×
              </a>
            )}
          </form>
          <button
            onClick={() => inputRef.current?.click()}
            className="shelf-primary"
            title="也可以拖入 EPUB、PDF 或 TXT 文件"
          >
            <UploadIcon className="h-4 w-4" /> 导入
          </button>
          <input ref={inputRef} type="file" accept=".epub,.pdf,.txt" multiple hidden onChange={onPick} />
        </header>

        {current && (
          <a className="resume-book" href={`/read/${current.id}`}>
            <div className="w-20 shrink-0 sm:w-24">
              <Cover item={current} priority />
            </div>
            <div className="min-w-0 flex-1">
              <div className="mb-2 text-xs tracking-widest opacity-75">继续阅读</div>
              <h2 className="line-clamp-2 font-serif text-lg font-semibold leading-snug sm:text-2xl">
                {current.title}
              </h2>
              <p className="mt-1 truncate text-xs opacity-75 sm:text-sm">
                {current.label || current.author || current.format.toUpperCase()}
              </p>
              <div className="mt-3 flex max-w-sm items-center gap-3 text-xs tabular-nums">
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-current/15">
                  <div className="h-full rounded-full bg-current" style={{ width: percent(current) }} />
                </div>
                {percent(current)}
              </div>
            </div>
            <span className="hidden rounded-full border border-current/25 px-5 py-2 text-sm sm:block">
              接着读　→
            </span>
          </a>
        )}

        <div className="mb-4 mt-4 flex items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">
            {query.q ? "搜索结果" : trash ? "回收站" : "我的书架"}{" "}
            <span className="ml-1 text-sm font-normal opacity-60">{total} 本</span>
          </h1>
          <select
            aria-label="按分组筛选"
            value={query.group}
            onChange={(e) => router.push(href({ group: e.target.value }))}
            className="shelf-control max-w-44 rounded-lg px-3 py-2 text-sm"
          >
            <option value="">全部分组</option>
            {[...new Set([...groups, ...(query.group ? [query.group] : [])])].map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        </div>
        <nav className="shelf-tabs mb-6 flex gap-5 overflow-auto text-sm sm:gap-8" aria-label="书架筛选">
          {Object.entries(views).map(([view, label]) => (
            <a
              key={view}
              aria-current={query.view === view ? "page" : undefined}
              href={href({ view, group: view === "trash" ? "" : query.group })}
            >
              {label}
            </a>
          ))}
        </nav>
        {items.length === 0 ? (
          query.view || query.q || query.group ? (
            <div className="py-24 text-center text-sm opacity-75">
              {trash && !query.q && !query.group ? "回收站是空的" : "没有符合条件的书籍"}　
              <Link href="/" className="underline">
                查看全部
              </Link>
            </div>
          ) : (
            <EmptyState />
          )
        ) : (
          <div className="grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-3 sm:gap-x-7 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {items.map((item) => (
              <article key={item.id} className="min-w-0">
                <a
                  href={!trash && item.status === "ready" ? `/read/${item.id}` : undefined}
                  className="group relative block"
                  aria-label={item.title}
                >
                  <Cover item={item} />
                  {item.favorite && (
                    <span
                      aria-label="已收藏"
                      className="absolute top-0 right-3 rounded-b bg-amber-200 px-1.5 py-1 text-xs text-amber-950"
                    >
                      ★
                    </span>
                  )}
                  {item.percent !== null && (
                    <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white tabular-nums">
                      {item.percent === 1 ? "已读" : percent(item)}
                    </span>
                  )}
                </a>
                <div className="mt-2 flex items-start">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={item.title}>
                      {item.title}
                    </p>
                    <p className="mt-1 truncate text-xs opacity-60">
                      {item.status !== "ready"
                        ? "未完成导入"
                        : [item.collection, item.author || item.format.toUpperCase()]
                            .filter(Boolean)
                            .join(" · ")}
                    </p>
                  </div>
                  <button
                    className="-mr-2 h-9 w-9 shrink-0 rounded-full hover:bg-current/10"
                    aria-label={`管理《${item.title}》`}
                    onClick={() => setEditing(item)}
                  >
                    •••
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
        {total > pageSize && (
          <nav aria-label="翻页" className="mt-10 flex justify-center gap-6 text-sm">
            {query.page > 1 && <a href={href({ page: query.page - 1 })}>上一页</a>}
            <span>
              {query.page} / {Math.ceil(total / pageSize)}
            </span>
            {query.page * pageSize < total && <a href={href({ page: query.page + 1 })}>下一页</a>}
          </nav>
        )}
        {editing && (
          <BookEditor
            item={items.find((item) => item.id === editing.id) ?? editing}
            groups={groups}
            trash={trash}
            close={() => setEditing(null)}
          />
        )}
      </div>
      {jobs.length > 0 && (
        <div className="fixed bottom-4 right-4 z-40 w-80 rounded-xl border border-stone-200 bg-white p-3 shadow-lg dark:border-stone-700 dark:bg-stone-900">
          <div className="max-h-56 space-y-2 overflow-auto">
            {jobs.map((j, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
                <span
                  className={
                    j.status === "error"
                      ? "text-red-600 dark:text-red-400"
                      : j.status === "done"
                        ? "text-green-600 dark:text-green-400"
                        : "text-stone-500 dark:text-stone-400"
                  }
                >
                  {j.status === "uploading" && j.message ? `上传中 ${j.message}` : STATUS_LABEL[j.status]}
                </span>
                <span className="truncate" title={j.name}>
                  {j.name}
                </span>
                {j.status === "error" && j.message && (
                  <span className="w-full break-words text-xs opacity-80">{j.message}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40">
          <div className="rounded-2xl bg-white px-8 py-6 text-lg font-medium shadow-xl dark:bg-stone-900">
            松开以上传入库
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="mx-auto flex max-w-6xl flex-col items-center justify-center rounded-2xl border border-dashed border-stone-300 py-32 text-center dark:border-stone-700">
      <p className="text-lg font-medium">书架还是空的</p>
      <p className="mt-2 text-sm text-stone-500 dark:text-stone-400">
        把 EPUB / PDF / TXT 文件拖到这里，或在手机上点「导入」
      </p>
    </div>
  );
}

function percent(item: ShelfItem) {
  return item.percent === 1 ? "100%" : Math.min(99, Math.round((item.percent ?? 0) * 100)) + "%";
}

function Cover({ item, priority = false }: { item: ShelfItem; priority?: boolean }) {
  const palettes = ["#365c53", "#99563e", "#38506a", "#79576b", "#6e6546"];
  const color = palettes[item.id.charCodeAt(1) % palettes.length];
  return (
    <div className="book-cover" style={{ backgroundColor: color }}>
      <div aria-hidden="true" className="absolute inset-0 flex flex-col justify-between px-[11%] py-[12%]">
        <span className="text-[9px] tracking-[.2em] opacity-80">{item.format.toUpperCase()}</span>
        <span className="line-clamp-4 break-words font-serif text-[11cqw] leading-snug">{item.title}</span>
        <span className="truncate border-t border-white/40 pt-2 text-[6cqw]">{item.author}</span>
      </div>
      {item.coverUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- covers use short-lived signed URLs
        <img
          key={item.coverUrl}
          src={item.coverUrl}
          alt=""
          loading={priority ? "eager" : "lazy"}
          decoding="async"
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </div>
  );
}

function BookEditor({
  item,
  groups,
  trash,
  close,
}: {
  item: ShelfItem;
  groups: string[];
  trash: boolean;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [title, setTitle] = useState(item.title);
  const [author, setAuthor] = useState(item.author ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cover, setCover] = useState<File>();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function submit(action: "save" | "remove" | "restore", data?: FormData) {
    if (busy) return;
    if (
      action === "remove" &&
      !window.confirm(
        trash
          ? `永久删除《${item.title}》和阅读进度？无法撤销。`
          : `将《${item.title}》移入回收站？可以随时还原。`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const url = "/api/books/" + item.id;
      if (action === "remove") {
        await api(url + (trash ? "?permanent=true" : ""), { method: "DELETE" });
      } else {
        const coverDataUrl = cover ? await resizeToCoverDataUrl(cover) : undefined;
        if (cover && !coverDataUrl) throw new Error("无法读取图片，请更换封面");
        await api(url, {
          method: "PATCH",
          body: JSON.stringify(
            action === "restore"
              ? { restore: true }
              : {
                  title,
                  author,
                  collection: data?.get("collection"),
                  favorite: data?.has("favorite"),
                  coverDataUrl,
                },
          ),
        });
      }
      close();
      router.refresh();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "保存失败");
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-label="管理书籍"
      className="book-editor"
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      onClose={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(trash ? "restore" : "save", new FormData(e.currentTarget));
        }}
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{trash ? "回收站" : "管理书籍"}</h2>
          <button type="button" disabled={busy} className="h-8 w-8 text-xl" aria-label="关闭" onClick={close}>
            ×
          </button>
        </div>
        {trash || item.status !== "ready" ? (
          <div className="break-words">
            {item.title}
            {!trash && item.fileSize > PART_SIZE && (
              <p className="mt-3 text-sm opacity-70">如上传中断，请重新导入原文件以继续上传。</p>
            )}
          </div>
        ) : (
          <fieldset disabled={busy} className="space-y-4 text-sm">
            <label>
              书名
              <input required maxLength={500} value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              作者
              <input maxLength={500} value={author} onChange={(e) => setAuthor(e.target.value)} />
            </label>
            {cleanTitle(title) !== title && (
              <button
                type="button"
                className="text-xs underline"
                onClick={() => {
                  setAuthor(author || authorFromFilename(title) || "");
                  setTitle(cleanTitle(title));
                }}
              >
                从书名提取作者并清理文件名
              </button>
            )}
            <label>
              分组
              <input
                name="collection"
                maxLength={60}
                list="groups"
                defaultValue={item.collection ?? ""}
                placeholder="选择或输入新分组，留空取消"
              />
            </label>
            <datalist id="groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
            <label>
              更换封面
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => setCover(e.target.files?.[0])}
              />
            </label>
            <label>
              <input type="checkbox" name="favorite" defaultChecked={item.favorite} />
              　加入收藏
            </label>
            <OfflineControls id={item.id} />
          </fieldset>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-500">
            {error}
          </p>
        )}
        <div className="mt-6 flex items-center justify-between text-sm">
          <button
            type="button"
            disabled={busy}
            className="text-red-500"
            onClick={() => void submit("remove")}
          >
            {trash ? "永久删除" : "移入回收站"}
          </button>
          {(trash || item.status === "ready") && (
            <button type="submit" className="shelf-primary" disabled={busy || (!trash && !title.trim())}>
              {busy ? "处理中…" : trash ? "还原书籍" : "保存"}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}
