"use client";

import JSZip from "jszip";

import { decodeXml, parseOpf, rootfilePath } from "@/lib/client/opf";
import { buildChapters, decodeText, detectEncoding } from "@/lib/client/txt";
import type { Chapter } from "@/drizzle/schema";

/**
 * Browser-side metadata/cover extraction (docs D9): the server only ever
 * receives a small JSON writeback, never book bytes.
 */

export interface ExtractedMeta {
  title?: string;
  author?: string;
  lang?: string;
  encoding?: string;
  chapters?: Chapter[];
  coverDataUrl?: string;
}

const COVER_MAX_W = 320;
/** A broken file must never block the upload; extraction is best effort. */
const EXTRACT_TIMEOUT_MS = 30000;

function withTimeout<T>(p: Promise<T>): Promise<T | null> {
  return Promise.race([
    p,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), EXTRACT_TIMEOUT_MS)),
  ]);
}

export async function extractMeta(file: File): Promise<ExtractedMeta> {
  const ext = file.name.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "epub":
      return (await withTimeout(epubMeta(file))) ?? {};
    case "pdf":
      return (await withTimeout(pdfMeta(file))) ?? {};
    case "txt":
      return (await withTimeout(txtMeta(file))) ?? {};
    default:
      throw new Error(`不支持的格式：.${ext ?? "?"}（仅支持 epub / pdf / txt）`);
  }
}

/* ---------- EPUB ---------- */

/**
 * Reads container.xml → OPF directly with JSZip. Only the two small XML parts
 * (and the cover) are inflated; epub.js is not involved — its reader path
 * downloads and parses far more than metadata needs.
 */
async function epubMeta(file: File): Promise<ExtractedMeta> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const read = async (path: string): Promise<Document | null> => {
    const entry = zip.files[path];
    if (!entry || entry.dir) return null;
    const text = decodeXml(await entry.async("uint8array"));
    const doc = new DOMParser().parseFromString(text, "application/xml");
    return doc.getElementsByTagName("parsererror").length > 0
      ? new DOMParser().parseFromString(text, "text/html") // not well-formed: best effort
      : doc;
  };

  const container = await read("META-INF/container.xml");
  const opfPath = rootfilePath(container) ?? findOpf(zip);
  const opf = opfPath ? await read(opfPath) : null;
  if (!opfPath || !opf) return {};

  const info = parseOpf(opf, opfPath);
  const meta: ExtractedMeta = {
    title: cleanStr(info.title),
    author: info.authors.length > 0 ? cleanStr(info.authors.join("、")) : undefined,
    lang: cleanStr(info.language)?.split("-")[0],
  };
  const cover = info.coverPath ? zip.files[info.coverPath] : undefined;
  if (cover && !cover.dir) {
    const blob = new Blob([(await cover.async("uint8array")) as BlobPart], {
      type: info.mediaTypes[info.coverPath as string] ?? "image/jpeg",
    });
    meta.coverDataUrl = await resizeToCoverDataUrl(blob);
  }
  return meta;
}

function findOpf(zip: JSZip): string | null {
  return Object.keys(zip.files).find((name) => /\.opf$/i.test(name)) ?? null;
}

/* ---------- PDF ---------- */

async function pdfMeta(file: File): Promise<ExtractedMeta> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  try {
    const info = (await doc.getMetadata()).info as {
      Title?: string;
      Author?: string;
    };
    const meta: ExtractedMeta = {
      title: cleanStr(info.Title),
      author: cleanStr(info.Author),
    };
    // first page → cover thumbnail
    try {
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(2, COVER_MAX_W / base.width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        await page.render({ canvasContext: ctx, canvas, viewport }).promise;
        meta.coverDataUrl = canvasToDataUrl(canvas);
      }
    } catch {
      // cover is optional
    }
    return meta;
  } finally {
    await task.destroy();
  }
}

/* ---------- TXT ---------- */

async function txtMeta(file: File): Promise<ExtractedMeta> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const enc = detectEncoding(buf);
  const text = decodeText(buf, enc);
  return {
    encoding: enc,
    chapters: buildChapters(text, buf, enc),
  };
}

/* ---------- helpers ---------- */

function cleanStr(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s.length > 0 && s !== "unknown" && s !== "untitled" ? s.slice(0, 500) : undefined;
}

export async function resizeToCoverDataUrl(src: Blob): Promise<string | undefined> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(src);
  } catch {
    return undefined;
  }
  try {
    const scale = Math.min(1, COVER_MAX_W / bitmap.width, 640 / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvasToDataUrl(canvas);
  } finally {
    bitmap.close();
  }
}

function canvasToDataUrl(canvas: HTMLCanvasElement): string {
  // Prefer WebP; Safari falls back to PNG transparently.
  return canvas.toDataURL("image/webp", 0.8);
}
