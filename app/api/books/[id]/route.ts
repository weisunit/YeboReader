import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";

import { getDb } from "@/lib/server/db";
import { books, type Chapter } from "@/drizzle/schema";
import { jsonError, sameOrigin } from "@/lib/server/http";
import { storageFor } from "@/lib/server/storage-registry";
import { coverKey } from "@/lib/server/storage";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENCODINGS = new Set(["utf-8", "utf-16le", "utf-16be", "gb18030"]);
const COVER_MIME_EXT: Record<string, string> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpeg",
};
const MAX_COVER_BYTES = 300 * 1024;

interface PatchBody {
  title?: string;
  collection?: string;
  favorite?: boolean;
  restore?: boolean;
  author?: string | null;
  lang?: string | null;
  encoding?: string | null;
  chapters?: Chapter[] | null;
  coverDataUrl?: string;
}

function validateChapters(chapters: Chapter[], fileSize: number): string | null {
  if (!Array.isArray(chapters)) return "chapters must be an array";
  if (chapters.length > 20000) return "too many chapters";
  let prevStart = -1;
  for (const c of chapters) {
    if (
      typeof c?.title !== "string" ||
      c.title.length === 0 ||
      c.title.length > 200 ||
      !Number.isInteger(c.start) ||
      !Number.isInteger(c.end) ||
      c.start < 0 ||
      c.end <= c.start ||
      c.end > fileSize ||
      c.start <= prevStart
    ) {
      return "invalid chapter entry";
    }
    prevStart = c.start;
  }
  return null;
}

/** Client writeback after browser-side extraction: metadata, cover, TXT index. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return jsonError(403, "cross-origin request rejected");
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return jsonError(400, "invalid book id");

  let body: PatchBody;
  try {
    body = await req.json();
  } catch {
    return jsonError(400, "invalid request body");
  }

  const [book] = await getDb().select().from(books).where(eq(books.id, id)).limit(1);
  if (!book) return jsonError(404, "book not found");

  const updates: Partial<typeof books.$inferInsert> = {};
  if (body.restore === true) {
    await getDb().update(books).set({ trashedAt: null }).where(eq(books.id, id));
    return NextResponse.json({ ok: true });
  }
  if (book.trashedAt) return jsonError(409, "请先还原书籍");
  if (body.collection !== undefined) {
    if (typeof body.collection !== "string" || body.collection.length > 60)
      return jsonError(400, "分组名称过长");
    updates.collection = body.collection.trim() || null;
  }
  if (typeof body.favorite === "boolean") updates.favorite = body.favorite;
  if (body.author != null && typeof body.author !== "string") return jsonError(400, "作者格式错误");
  if (typeof body.title === "string" && body.title.trim()) updates.title = body.title.trim().slice(0, 500);
  if (body.author !== undefined) updates.author = body.author?.trim() || null;
  if (body.lang !== undefined) updates.lang = body.lang?.trim() || null;
  if (body.encoding !== undefined) {
    if (body.encoding && !ENCODINGS.has(body.encoding)) {
      return jsonError(400, "unsupported encoding");
    }
    updates.encoding = body.encoding;
  }
  if (body.chapters !== undefined) {
    if (body.chapters !== null) {
      const err = validateChapters(body.chapters, book.fileSize);
      if (err) return jsonError(400, err);
    }
    updates.chapters = body.chapters;
  }

  // Cover: small data URL (already resized client-side) → stored as its own object.
  if (body.coverDataUrl) {
    const m = /^data:(image\/(?:webp|png|jpeg));base64,(.+)$/.exec(body.coverDataUrl);
    if (!m) return jsonError(400, "cover must be a base64 image data URL");
    const [, mime, b64] = m;
    const buf = Buffer.from(b64, "base64");
    if (buf.byteLength === 0 || buf.byteLength > MAX_COVER_BYTES) {
      return jsonError(400, "cover too large (300KB max)");
    }
    const key = coverKey(id, COVER_MIME_EXT[mime]);
    await (await storageFor(book.storageId)).putObject(key, buf, mime);
    updates.coverKey = key;
  }

  // Marking ready requires the book file to actually exist in storage.
  if (book.status === "uploading") {
    const exists = await (await storageFor(book.storageId)).objectExists(book.fileKey);
    if (!exists) return jsonError(409, "book file not uploaded yet");
    updates.status = "ready";
    updates.uploadId = null;
  }

  if (!Object.keys(updates).length) return jsonError(400, "没有可更新的字段");
  const [updated] = await getDb().update(books).set(updates).where(eq(books.id, id)).returning();
  return NextResponse.json(updated);
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return jsonError(403, "cross-origin request rejected");
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return jsonError(400, "invalid book id");

  const [book] = await getDb().select().from(books).where(eq(books.id, id)).limit(1);
  if (!book) return jsonError(404, "book not found");

  if (req.nextUrl.searchParams.get("permanent") !== "true") {
    await getDb().update(books).set({ trashedAt: new Date() }).where(eq(books.id, id));
    return NextResponse.json({ ok: true });
  }
  if (!book.trashedAt) return jsonError(409, "请先移入回收站");
  try {
    const store = await storageFor(book.storageId);
    if (book.uploadId) await store.abortUpload(book.fileKey, book.uploadId);
    const keys = [book.fileKey, book.coverKey].filter((key): key is string => !!key && key !== "pending");
    await store.deleteObjects(keys);
  } catch {
    return jsonError(502, "文件清理失败，请重试");
  }
  await getDb().delete(books).where(eq(books.id, id));
  return NextResponse.json({ ok: true });
}
