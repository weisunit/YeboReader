"use client";

import { decodeXml } from "@/lib/client/opf";

/**
 * Range-request ZIP reader: opens a remote EPUB without downloading it.
 *
 * One request for the central directory (read from the file tail), then byte
 * ranges for individual entries on demand. Small entries are fetched in
 * windows that also cover their neighbours, so reading a chapter usually
 * brings along the next few.
 */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  /** Position in offset order, for window planning. */
  order: number;
}

interface Chunk {
  /** Byte offset of data[0] within the archive. */
  start: number;
  data: Uint8Array;
}

/** The archive needs a capability this reader lacks; callers fall back to a full download. */
export class UnsupportedZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedZipError";
  }
}

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

const EOCD_MAX = 22 + 65535;
/** Archives up to this size are fetched whole: one request, no range math. */
const WHOLE_FILE_LIMIT = 2 * 1024 * 1024;
/** Speculative first read, requested in parallel with the file tail. */
const HEAD_WINDOW = 128 * 1024;
/** Text already cached (by the head window) below which the cluster is fetched anyway. */
const WARM_TEXT_BYTES = 64 * 1024;
const WINDOW_LIMIT = 512 * 1024;
const WINDOW_BIG_ENTRY = 128 * 1024;
const CHUNK_CACHE_LIMIT = 24 * 1024 * 1024;
const BLOB_CACHE_LIMIT = 96 * 1024 * 1024;
const TEXT_LIKE = /\.(x?html?|xml|opf|ncx|css|svg)$/i;

export class RemoteZip {
  private entries = new Map<string, ZipEntry>();
  private ordered: ZipEntry[] = [];
  private size = 0;
  private chunks: Chunk[] = [];
  private chunkBytes = 0;
  private inflight = new Map<string, Promise<Uint8Array>>();
  private reads = new Map<string, Promise<Uint8Array>>();
  private blobCache = new Map<string, { blob: Blob; bytes: number }>();
  private blobBytes = 0;
  private aborter = new AbortController();
  private closed = false;
  private url: string;
  private renew: () => Promise<string>;

  private constructor(url: string, renew: () => Promise<string>) {
    this.url = url;
    this.renew = renew;
  }

  static async open(url: string, renew: () => Promise<string>): Promise<RemoteZip> {
    const zip = new RemoteZip(url, renew);
    await zip.init();
    return zip;
  }

  /** Size of the archive in bytes. */
  get totalBytes(): number {
    return this.size;
  }

  has(name: string): boolean {
    return this.lookup(name) !== undefined;
  }

  close(): void {
    this.closed = true;
    this.aborter.abort();
    this.chunks = [];
    this.chunkBytes = 0;
    this.blobCache.clear();
    this.blobBytes = 0;
  }

  /** Raw (uncompressed) bytes of an entry. */
  readBytes(name: string): Promise<Uint8Array> {
    const entry = this.lookup(name);
    if (!entry) return Promise.reject(new Error(`ZIP entry not found: ${name}`));
    const running = this.reads.get(entry.name);
    if (running) return running;
    const task = this.readEntry(entry).finally(() => this.reads.delete(entry.name));
    this.reads.set(entry.name, task);
    return task;
  }

  async readText(name: string): Promise<string> {
    return decodeXml(await this.readBytes(name));
  }

  /**
   * Blob of an entry, cached by path. Reading the same image twice returns the
   * same Blob, so the object URL built from it can be reused.
   */
  readBlob(name: string, mime = "application/octet-stream"): Promise<Blob> {
    const entry = this.lookup(name);
    if (!entry) return Promise.reject(new Error(`ZIP entry not found: ${name}`));
    const hit = this.blobCache.get(entry.name);
    if (hit) {
      // most recently used last
      this.blobCache.delete(entry.name);
      this.blobCache.set(entry.name, hit);
      return Promise.resolve(hit.blob);
    }
    return this.readBytes(entry.name).then((bytes) => {
      const blob = new Blob([bytes as BlobPart], { type: mime });
      this.blobCache.set(entry.name, { blob, bytes: blob.size });
      this.blobBytes += blob.size;
      while (this.blobBytes > BLOB_CACHE_LIMIT && this.blobCache.size > 1) {
        const oldest = this.blobCache.entries().next().value as
          | [string, { bytes: number }]
          | undefined;
        if (!oldest) break;
        this.blobCache.delete(oldest[0]);
        this.blobBytes -= oldest[1].bytes;
      }
      return blob;
    });
  }

  /** Parses an XML/XHTML entry into a Document, tolerating sloppy HTML. */
  async readXml(name: string): Promise<Document> {
    const text = await this.readText(name);
    const isHtml = /\.html?$/i.test(name);
    const doc = new DOMParser().parseFromString(
      text,
      isHtml ? "text/html" : "application/xhtml+xml",
    );
    if (isHtml || !hasParserError(doc)) return doc;
    // Not well-formed XML (common in real-world EPUBs): parse as HTML instead.
    return new DOMParser().parseFromString(text, "text/html");
  }

  /* ----------------------------- init -------------------------------- */

  private async init(): Promise<void> {
    if (typeof DecompressionStream === "undefined") {
      throw new UnsupportedZipError("DecompressionStream is not available");
    }

    // Two requests in parallel: the tail carries the central directory, and
    // archives almost always start with the container, the OPF and the first
    // chapters. With cross-border latency of seconds per request, a speculative
    // head window pays for itself.
    const [tail, head] = await Promise.all([
      this.fetchRange(0, EOCD_MAX, true),
      this.fetchRange(0, HEAD_WINDOW, false).catch(() => null),
    ]);
    const eocd = findEocd(tail);
    if (eocd < 0) throw new UnsupportedZipError("End of central directory not found");
    const totalEntries = u16(tail, eocd + 10);
    const cdSize = u32(tail, eocd + 12);
    const cdOffset = u32(tail, eocd + 16);
    const tailStart = this.size - tail.length;
    this.addChunk(tailStart, tail);
    if (head) this.addChunk(0, head);
    if (
      totalEntries === 0xffff ||
      cdSize === 0xffffffff ||
      cdOffset === 0xffffffff ||
      cdOffset + cdSize > this.size
    ) {
      throw new UnsupportedZipError("ZIP64 archives are not supported by the range reader");
    }

    let cd: Uint8Array;
    if (cdOffset >= tailStart && cdOffset + cdSize <= this.size) {
      cd = tail.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize);
    } else {
      cd = await this.range(cdOffset, cdSize);
    }

    const list: ZipEntry[] = [];
    let p = 0;
    while (p + 46 <= cd.length && u32(cd, p) === SIG_CEN) {
      const flags = u16(cd, p + 8);
      const method = u16(cd, p + 10);
      const compressedSize = u32(cd, p + 20);
      const uncompressedSize = u32(cd, p + 24);
      const nameLen = u16(cd, p + 28);
      const extraLen = u16(cd, p + 30);
      const commentLen = u16(cd, p + 32);
      const localOffset = u32(cd, p + 42);
      if (flags & 0x1 || method === 99) {
        throw new UnsupportedZipError("Encrypted archives are not supported");
      }
      if (
        compressedSize === 0xffffffff ||
        uncompressedSize === 0xffffffff ||
        localOffset === 0xffffffff
      ) {
        throw new UnsupportedZipError("ZIP64 archives are not supported by the range reader");
      }
      list.push({
        name: decodeName(cd.subarray(p + 46, p + 46 + nameLen), Boolean(flags & 0x800)),
        method,
        compressedSize,
        uncompressedSize,
        localOffset,
        order: 0,
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (list.length === 0) throw new UnsupportedZipError("Archive has no entries");

    this.ordered = list.sort((a, b) => a.localOffset - b.localOffset);
    this.ordered.forEach((e, i) => {
      e.order = i;
      this.entries.set(e.name, e);
    });

    // Make sure the first page needs no further round trip: whole small files,
    // otherwise the cluster of text entries (container/OPF/nav, leading chapters).
    if (this.size <= WHOLE_FILE_LIMIT) {
      if (!this.covered(0, this.size)) this.addChunk(0, await this.fetchRange(0, this.size, false));
    } else {
      const text = this.ordered.filter((e) => TEXT_LIKE.test(e.name));
      const { cached, total } = this.coveredTextBytes();
      if (text.length > 0 && cached < Math.min(total, WARM_TEXT_BYTES)) {
        const first = text[0].localOffset;
        let lastEnd = first;
        for (const e of text) lastEnd = Math.max(lastEnd, e.localOffset + e.compressedSize);
        const span = Math.min(lastEnd - first, 2 * WINDOW_LIMIT);
        const length = Math.min(Math.max(span + 1024, WINDOW_LIMIT), this.size - first);
        await this.range(first, length); // cache-aware: may already be covered
      }
    }
  }

  /** Compressed size of text-like entries (OPF, nav, chapters): cached vs total. */
  private coveredTextBytes(): { cached: number; total: number } {
    let cached = 0;
    let total = 0;
    for (const e of this.ordered) {
      if (!TEXT_LIKE.test(e.name)) continue;
      total += e.compressedSize;
      if (this.covered(e.localOffset, e.localOffset + e.compressedSize)) cached += e.compressedSize;
    }
    return { cached, total };
  }

  private covered(start: number, end: number): boolean {
    return this.cachedSlice(start, end - start) !== null;
  }

  /* ----------------------------- reads ------------------------------- */

  private lookup(name: string): ZipEntry | undefined {
    if (this.entries.has(name)) return this.entries.get(name);
    try {
      return this.entries.get(decodeURIComponent(name));
    } catch {
      return undefined;
    }
  }

  private async readEntry(entry: ZipEntry): Promise<Uint8Array> {
    // Local header: 30 bytes + name (known) + extra field (almost always short).
    const headerMax = 30 + byteLength(entry.name) + 512;
    const win =
      entry.compressedSize > WINDOW_BIG_ENTRY
        ? {
            start: entry.localOffset,
            length: Math.min(headerMax + entry.compressedSize, this.size - entry.localOffset),
          }
        : this.planWindow(entry);
    const buf = await this.range(win.start, win.length);
    const h = entry.localOffset - win.start;
    if (h + 30 > buf.length || u32(buf, h) !== SIG_LOC) {
      throw new Error(`Corrupt zip entry: ${entry.name}`);
    }
    const dataStart = h + 30 + u16(buf, h + 26) + u16(buf, h + 28);
    let compressed = buf.subarray(dataStart, dataStart + entry.compressedSize);
    if (compressed.length < entry.compressedSize) {
      // extra field longer than expected: fetch the data range directly
      compressed = await this.range(
        entry.localOffset + (dataStart - h),
        entry.compressedSize,
      );
    }
    if (entry.method === 0) return compressed.slice();
    if (entry.method !== 8) {
      throw new UnsupportedZipError(`Unsupported compression method ${entry.method}`);
    }
    return inflateRaw(compressed, entry.uncompressedSize);
  }

  /** Window for a small entry: extend over the following small neighbours. */
  private planWindow(entry: ZipEntry): { start: number; length: number } {
    const start = entry.localOffset;
    let end = Math.min(start + 30 + byteLength(entry.name) + 512 + entry.compressedSize, this.size);
    for (let j = entry.order + 1; j < this.ordered.length; j++) {
      const next = this.ordered[j];
      if (next.compressedSize > WINDOW_BIG_ENTRY) break;
      const nextEnd = Math.min(
        next.localOffset + 30 + byteLength(next.name) + 512 + next.compressedSize,
        this.size,
      );
      if (nextEnd - start > WINDOW_LIMIT) break;
      end = nextEnd;
    }
    return { start, length: end - start };
  }

  /* ----------------------------- cache ------------------------------- */

  private addChunk(start: number, data: Uint8Array): void {
    if (data.length === 0) return;
    this.chunks.push({ start, data });
    this.chunkBytes += data.length;
    while (this.chunkBytes > CHUNK_CACHE_LIMIT && this.chunks.length > 1) {
      const evicted = this.chunks.shift() as Chunk;
      this.chunkBytes -= evicted.data.length;
    }
  }

  private cachedSlice(start: number, length: number): Uint8Array | null {
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const c = this.chunks[i];
      if (c.start <= start && start + length <= c.start + c.data.length) {
        return c.data.subarray(start - c.start, start - c.start + length);
      }
    }
    return null;
  }

  /* ---------------------------- network ------------------------------ */

  private range(start: number, length: number): Promise<Uint8Array> {
    const key = `${start}:${length}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const cached = this.cachedSlice(start, length);
    if (cached) return Promise.resolve(cached);
    const task = this.fetchRange(start, length, false)
      .then((data) => {
        this.addChunk(start, data);
        return data;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  private async fetchRange(start: number, length: number, suffix: boolean): Promise<Uint8Array> {
    if (this.closed) throw new Error("ZIP reader closed");
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(this.url, {
        headers: { Range: suffix ? `bytes=-${length}` : `bytes=${start}-${start + length - 1}` },
        signal: this.aborter.signal,
        cache: "no-store",
      });
      if ((res.status === 401 || res.status === 403) && attempt === 0) {
        // presigned URL expired mid-session: renew once and retry
        await res.body?.cancel().catch(() => {});
        this.url = await this.renew();
        continue;
      }
      if (res.status === 206) {
        const data = new Uint8Array(await res.arrayBuffer());
        const total = totalFromContentRange(res.headers.get("Content-Range"));
        if (suffix && total === null) {
          throw new UnsupportedZipError("Server did not report the archive size");
        }
        if (total !== null) this.size = total;
        // a range reaching past the end of the file legitimately comes back short
        if (!suffix && data.length !== length && start + data.length !== this.size) {
          throw new Error("Truncated range response");
        }
        return data;
      }
      if (res.status === 200) {
        const data = new Uint8Array(await res.arrayBuffer());
        this.size = data.length;
        // the server ignored Range: only a whole tiny file is usable as-is
        if (suffix && data.length <= EOCD_MAX) return data;
        throw new UnsupportedZipError("Server does not support range requests");
      }
      await res.body?.cancel();
      throw new Error(`读取文件失败（HTTP ${res.status}）`);
    }
  }
}

/* ------------------------------ helpers ------------------------------- */

function u16(b: Uint8Array, i: number): number {
  return b[i] | (b[i + 1] << 8);
}

function u32(b: Uint8Array, i: number): number {
  return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

function findEocd(tail: Uint8Array): number {
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) === SIG_EOCD) return i;
  }
  return -1;
}

/** `bytes 100-399/1234` → 1234; `bytes 0-99/*` → null. */
function totalFromContentRange(header: string | null): number | null {
  const m = /\/(\d+|\*)$/.exec(header ?? "");
  if (!m || m[1] === "*") return null;
  return Number(m[1]);
}

function decodeName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return new TextDecoder("utf-8").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // zip tools on Chinese Windows write GBK names without the UTF-8 flag
    return new TextDecoder("gb18030").decode(bytes);
  }
}

function hasParserError(doc: Document): boolean {
  return (
    doc.documentElement?.nodeName === "parsererror" ||
    doc.getElementsByTagName("parsererror").length > 0
  );
}

async function inflateRaw(bytes: Uint8Array, expected: number): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  if (expected > 0 && out.length !== expected) {
    throw new Error(`Corrupt zip entry: expected ${expected} bytes, got ${out.length}`);
  }
  return out;
}
