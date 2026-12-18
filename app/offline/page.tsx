"use client";
/* eslint-disable @next/next/no-html-link-for-pages -- Offline navigation must not depend on RSC fetches. */
import { useEffect, useState } from "react";
import { copies, type Copy } from "@/lib/client/offline";
import { ReaderHost } from "@/components/reader/ReaderHost";
import { OfflineControls } from "@/components/shelf/OfflineControls";
import { APP_NAME } from "@/lib/brand";
import { Install } from "@/components/Pwa";

export default function Offline() {
  const [items, setItems] = useState<Copy[]>();
  const [active, setActive] = useState<Copy>();
  const [message, setMessage] = useState("");
  function load() {
    copies()
      .then((rows) => {
        setItems(rows);
        const id = new URLSearchParams(location.search).get("book");
        if (!id) return;
        const found = rows.find((c) => c.book.id === id && c.size === c.received);
        if (!found) {
          setMessage("本机没有这本书的完整副本。");
          return;
        }
        const latest = localStorage.getItem("readers:synced:" + id);
        setActive({ ...found, progress: latest ? JSON.parse(latest) : found.progress });
      })
      .catch(() => setMessage("无法读取本机存储，请检查浏览器设置。"));
  }
  useEffect(() => {
    load();
  }, []);
  if (active)
    return <ReaderHost book={active.book} initialProgress={active.progress} localMarks={active.marks} />;
  return (
    <main className="mx-auto max-w-2xl px-5 py-10">
      <p className="mb-2 text-sm opacity-70">{APP_NAME}</p>
      <header className="flex items-center justify-between">
        <h1 className="font-serif text-2xl font-semibold">离线书库</h1>
        <a href="/" className="text-sm underline">
          在线书架
        </a>
      </header>
      <Install />
      <p className="mb-5 text-sm opacity-75">
        副本仅保存在当前浏览器，退出登录或删除云端书籍后仍可打开。清理站点数据会删除副本和未同步的进度。
      </p>
      {message && <p role="alert">{message}</p>}
      {!items && !message && "正在读取本机书库…"}
      {items?.length === 0 && (
        <p className="py-12 text-center">在在线书架打开书籍管理，选择「保存到离线书库」。</p>
      )}
      {items?.map(({ book, size, received }) => (
        <article key={book.id} className="mb-4 rounded-2xl border border-current/15 p-5">
          <h2 className="mb-4 flex items-center justify-between gap-3 font-serif text-lg">
            <span className="break-all">
              {book.title} <small className="opacity-60">{book.format.toUpperCase()}</small>
            </span>
            {size === received && (
              <a className="shrink-0 text-sm underline" href={"/offline?book=" + book.id}>
                开始阅读
              </a>
            )}
          </h2>
          <OfflineControls id={book.id} refresh={load} />
        </article>
      ))}
    </main>
  );
}
