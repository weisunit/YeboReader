import type { HostBook } from "@/components/reader/ReaderHost";
import type { Annotation, Locator } from "@/drizzle/schema";
import { api } from "./api";
import { PART_SIZE } from "@/lib/transfers";

type Snapshot = { revision: string; locator: Locator; percent: number } | null;
type Ticket = { url: string; book: HostBook; progress: Snapshot; size: number };
export type Copy = Omit<Ticket, "url"> & { received: number; marks: Annotation[] };

function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("readers-offline", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("books", { keyPath: "book.id" });
      req.result.createObjectStore("chunks");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function transaction<T>(
  write: boolean,
  run: (books: IDBObjectStore, chunks: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(["books", "chunks"], write ? "readwrite" : "readonly");
      tx.onabort = () => reject(tx.error);
      const req = run(tx.objectStore("books"), tx.objectStore("chunks"));
      tx.oncomplete = () => resolve(req.result);
    });
  } finally {
    db.close();
  }
}
const range = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
export const copies = (): Promise<Copy[]> => transaction(false, (b) => b.getAll());
export const getCopy = (id: string): Promise<Copy | undefined> => transaction(false, (b) => b.get(id));
function exclusive<T>(id: string, task: () => Promise<T>) {
  return navigator.locks
    ? navigator.locks.request("readers:" + id, { ifAvailable: true }, (lock) => {
        if (!lock) throw new Error("另一个窗口正在下载");
        return task();
      })
    : task();
}
export function removeCopy(id: string) {
  return exclusive(id, async () => {
    await transaction(true, (b, c) => {
      c.delete(range(id));
      return b.delete(id);
    });
    localStorage.removeItem("readers:synced:" + id);
  });
}
export async function cachedFile(id: string) {
  const copy = await getCopy(id);
  if (!copy || copy.received !== copy.size) return null;
  const blobs: Blob[] = await transaction(false, (_, c) => c.getAll(range(id)));
  const blob = new Blob(blobs, {
    type: { pdf: "application/pdf", epub: "application/epub+zip", txt: "text/plain" }[copy.book.format],
  });
  return blob.size === copy.size ? blob : null;
}
export function download(id: string, signal: AbortSignal, report: (copy: Copy) => void) {
  return exclusive(id, async () => {
    const [{ url, size, book, progress }, marks, old] = await Promise.all([
      api<Ticket>("/api/file/" + id + "?offline=1", { signal }),
      api<Annotation[]>("/api/books/" + id + "/annotations", { signal }),
      getCopy(id),
    ]);
    if (old && old.size !== size) throw new Error("书籍已变更，请移除旧副本");
    const copy = { book, progress, size, marks, received: old?.received ?? 0 };
    localStorage.setItem("readers:synced:" + id, JSON.stringify(progress));
    await transaction(true, (b) => b.put(copy));
    report({ ...copy });
    while (copy.received < size) {
      const start = copy.received,
        end = Math.min(start + PART_SIZE, size) - 1;
      const res = await fetch(url, {
        signal,
        cache: "no-store",
        headers: { Range: "bytes=" + start + "-" + end },
      });
      const full = res.status === 200 && start === 0 && end === size - 1;
      if (
        !full &&
        (res.status !== 206 || res.headers.get("Content-Range") !== "bytes " + start + "-" + end + "/" + size)
      )
        throw new Error("分片读取失败，请联网后继续下载");
      const blob = await res.blob();
      if (blob.size !== end - start + 1) throw new Error("下载中断，请继续下载");
      signal.throwIfAborted();
      copy.received = end + 1;
      // Commit the offset and the corresponding bytes together.
      await transaction(true, (b, c) => {
        c.put(blob, [id, start]);
        return b.put(copy);
      });
      report({ ...copy });
    }
  });
}
