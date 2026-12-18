"use client";
import { APP_NAME } from "@/lib/brand";
import { useEffect, useState } from "react";
import { ProgressSyncer } from "@/lib/client/progress-sync";

function replay() {
  if (!navigator.onLine || location.pathname === "/login") return;
  const reading = location.pathname.split("/read/")[1] || new URLSearchParams(location.search).get("book");
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith("readers:pending:")) continue;
      const id = key.slice("readers:pending:".length);
      const snapshot = localStorage.getItem("readers:synced:" + id);
      if (!snapshot || id === reading) continue;
      const sync = new ProgressSyncer(id, JSON.parse(snapshot)?.revision ?? null, () => {});
      sync.start();
      sync.dispose();
    }
  } catch {
    /* private storage may be disabled */
  }
}
export function Pwa() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator)
      void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
    window.addEventListener("online", replay);
    replay();
    return () => window.removeEventListener("online", replay);
  }, []);
  return null;
}

export function Install() {
  const [prompt, setPrompt] = useState<(Event & { prompt: () => Promise<void> }) | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const offer = (e: Event) => {
      e.preventDefault();
      setPrompt(e as Event & { prompt: () => Promise<void> });
    };
    window.addEventListener("beforeinstallprompt", offer);
    if ("serviceWorker" in navigator) void navigator.serviceWorker.ready.then(() => setReady(true));
    return () => window.removeEventListener("beforeinstallprompt", offer);
  }, []);
  return (
    <section className="my-5 rounded-xl bg-current/5 p-4 text-sm leading-6">
      <p role="status">
        {ready ? "离线阅读器已就绪" : "离线阅读器尚未就绪，请联网并使用支持离线存储的 HTTPS 浏览器。"}
      </p>
      {prompt ? (
        <button
          className="rounded-full bg-emerald-900 px-4 py-2 text-white hover:bg-emerald-800 mt-2"
          onClick={() => {
            void prompt.prompt();
            setPrompt(null);
          }}
        >
          安装 {APP_NAME}
        </button>
      ) : (
        <p className="opacity-70">可从浏览器菜单安装应用，或在 Safari 的分享菜单中选择「添加到主屏幕」。</p>
      )}
    </section>
  );
}
