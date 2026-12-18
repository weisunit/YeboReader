"use client";
import { useEffect, useState, useRef } from "react";
import { download, getCopy, removeCopy, type Copy } from "@/lib/client/offline";

export function OfflineControls({ id, refresh }: { id: string; refresh?: () => void }) {
  const [copy, setCopy] = useState<Copy>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    let active = true;
    getCopy(id)
      .then((c) => {
        if (active) setCopy(c);
      })
      .catch(() => setMessage("本机存储不可用"));
    return () => {
      active = false;
      controller.current?.abort();
    };
  }, [id]);
  async function run(remove: boolean) {
    const ctrl = new AbortController();
    controller.current = ctrl;
    setBusy(true);
    setMessage("");
    try {
      if (remove) {
        await removeCopy(id);
        setCopy(undefined);
      } else {
        await download(id, ctrl.signal, setCopy);
        void navigator.storage?.persist?.().catch(() => false);
      }
    } catch (e) {
      setMessage(
        ctrl.signal.aborted
          ? "已暂停"
          : e instanceof DOMException && e.name === "QuotaExceededError"
            ? "空间不足，请清理本机存储"
            : e instanceof Error
              ? e.message
              : "操作失败",
      );
    } finally {
      setBusy(false);
      refresh?.();
    }
  }
  const done = copy && copy.received === copy.size;
  return (
    <div className="space-y-2 border-t border-current/15 pt-3 text-sm">
      {!refresh && (
        <p className="text-xs opacity-70">保存正文与标注快照，退出登录后本机仍可阅读。关闭窗口会暂停下载。</p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {copy && (
          <span className="tabular-nums">
            {done ? "已离线保存" : Math.floor((100 * copy.received) / copy.size) + "%"} ·{" "}
            {(copy.size / 1048576).toFixed(2)} MB
          </span>
        )}
        {busy ? (
          <button type="button" onClick={() => controller.current?.abort()}>
            暂停
          </button>
        ) : (
          <>
            <button
              type="button"
              className="rounded-full bg-emerald-900 px-4 py-2 text-white hover:bg-emerald-800"
              onClick={() => void run(false)}
            >
              {done ? "更新标注" : copy ? "继续下载" : "保存到离线书库"}
            </button>
            {copy && (
              <button type="button" onClick={() => void run(true)}>
                移除副本
              </button>
            )}
          </>
        )}
      </div>
      <div role="status">{message}</div>
    </div>
  );
}
