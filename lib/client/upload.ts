"use client";

import { PART_SIZE, fingerprint, remainingParts, partBytes } from "@/lib/transfers";
import { api } from "@/lib/client/api";
import { authorFromFilename, cleanTitle } from "@/lib/client/filename";
import { extractMeta } from "@/lib/client/meta-extract";

export interface UploadStep {
  file: File;
  status: "extracting" | "uploading" | "finalizing" | "done" | "error";
  message?: string;
}

/** XHR instead of fetch: only XHR exposes upload progress events. */
function xhrPut(url: string, file: Blob, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.timeout = 30 * 60 * 1000; // slow cross-border uplinks are real
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`上传对象存储失败（${xhr.status}）`));
    };
    xhr.onerror = () => reject(new Error("上传对象存储失败：网络错误"));
    xhr.ontimeout = () => reject(new Error("上传超时，请重试或改用小文件"));
    xhr.send(file);
  });
}

/**
 * Full local-upload pipeline (docs D2/D9):
 * extract in browser → book row + presigned PUT → direct upload → writeback.
 * Extraction is best-effort; the upload itself always proceeds.
 */
export async function uploadBook(
  file: File,
  onStep: (status: UploadStep["status"], message?: string) => void,
): Promise<void> {
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (!ext || !["epub", "pdf", "txt"].includes(ext)) {
    throw new Error("仅支持 EPUB / PDF / TXT 文件");
  }

  if (file.size > 2 * 1024 ** 3) throw new Error("单本书最大 2 GB");
  onStep("extracting");
  const digest = file.size > PART_SIZE ? await fingerprint(file) : undefined;
  const meta = await extractMeta(file);
  // files without embedded metadata fall back to a cleaned-up file name
  const title = meta.title || cleanTitle(file.name);
  const author = meta.author || authorFromFilename(file.name);

  onStep("uploading");
  const requestTicket = (allowDuplicate: boolean) =>
    api<{ bookId: string; uploadUrl: string } | { duplicate: string }>("/api/upload-ticket", {
      method: "POST",
      body: JSON.stringify({
        format: ext,
        filename: file.name,
        allowDuplicate,
        fingerprint: digest,
        size: file.size,
        title,
        author,
      }),
    });

  let ticket = await requestTicket(false);
  if ("duplicate" in ticket) {
    if (!window.confirm(`《${ticket.duplicate}》与该文件同名且大小相同，仍要重复导入吗？`)) {
      throw new Error("已跳过重复文件");
    }
    ticket = await requestTicket(true);
    if ("duplicate" in ticket) throw new Error("无法重复导入");
  }
  if (digest) {
    const path = "/api/books/" + ticket.bookId + "/parts";
    const request = <T>(action: string, part?: number) =>
      api<T>(path, { method: "POST", body: JSON.stringify({ action, part, fingerprint: digest }) });
    try {
      const state = await request<{ complete?: boolean; done: number[] }>("status");
      if (!state.complete) {
        const missing = remainingParts(file.size, state.done);
        let sent = file.size - missing.reduce((n, p) => n + partBytes(file.size, p), 0);
        for (const part of missing) {
          const start = (part - 1) * PART_SIZE;
          const blob = file.slice(start, start + PART_SIZE);
          for (let attempt = 0; ; attempt++) {
            try {
              const { url } = await request<{ url: string }>("sign", part);
              await xhrPut(url, blob, (pct) =>
                onStep("uploading", Math.floor((100 * (sent + blob.size * pct)) / file.size) + "%"),
              );
              break;
            } catch (err) {
              if (attempt >= 2 || !navigator.onLine) throw err;
              await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
            }
          }
          sent += blob.size;
        }
        await request("complete");
      }
    } catch (e) {
      throw new Error((e instanceof Error ? e.message : "上传中断") + "，重新导入原文件可续传");
    }
  } else {
    await xhrPut(ticket.uploadUrl, file, (pct) => onStep("uploading", Math.round(pct * 100) + "%"));
  }

  onStep("finalizing");
  await api(`/api/books/${ticket.bookId}`, {
    method: "PATCH",
    body: JSON.stringify({
      title,
      author,
      lang: meta.lang,
      encoding: meta.encoding,
      chapters: meta.chapters,
      coverDataUrl: meta.coverDataUrl,
    }),
  });

  onStep("done");
}
