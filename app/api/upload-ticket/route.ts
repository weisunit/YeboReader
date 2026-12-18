import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";

import { getDb } from "@/lib/server/db";
import { books } from "@/drizzle/schema";
import { jsonError, sameOrigin } from "@/lib/server/http";
import { PART_SIZE } from "@/lib/transfers";
import { storageFor, defaultId } from "@/lib/server/storage-registry";
import { bookKey } from "@/lib/server/storage";

export const runtime = "nodejs";

const FORMATS = new Set(["epub", "pdf", "txt"]);
const MAX_SIZE = 2 * 1024 * 1024 * 1024; // 2GB sanity cap

/**
 * Creates the book row ('uploading' placeholder) and issues a presigned PUT
 * URL so the browser uploads the file straight to object storage (docs D2).
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return jsonError(403, "cross-origin request rejected");
  let body: {
    format?: string;
    filename?: string;
    size?: number;
    title?: string;
    author?: string;
    allowDuplicate?: boolean;
    fingerprint?: string;
  };
  try {
    body = await req.json();
  } catch {
    return jsonError(400, "invalid request body");
  }

  const format = body.format;
  if (!format || !FORMATS.has(format)) {
    return jsonError(400, "format must be one of epub/pdf/txt");
  }
  const filename = (body.filename || "").split(/[\\/]/).pop() || "";
  if (!filename || filename.length > 255) {
    return jsonError(400, "invalid filename");
  }
  const size = Number(body.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_SIZE) {
    return jsonError(400, "invalid file size");
  }

  const fingerprint = size > PART_SIZE && body.fingerprint ? body.fingerprint : null;
  if (fingerprint) {
    if (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint))
      return jsonError(400, "文件指纹无效");
    const [existing] = await getDb()
      .select({ id: books.id })
      .from(books)
      .where(
        and(
          eq(books.fingerprint, fingerprint),
          eq(books.format, format),
          eq(books.fileSize, size),
          eq(books.status, "uploading"),
          isNull(books.trashedAt),
        ),
      )
      .limit(1);
    if (existing) return NextResponse.json({ bookId: existing.id, multipart: true });
  }
  if (!body.allowDuplicate) {
    const [duplicate] = await getDb()
      .select({ title: books.title })
      .from(books)
      .where(
        and(
          eq(books.filename, filename),
          eq(books.fileSize, size),
          eq(books.status, "ready"),
          isNull(books.trashedAt),
        ),
      )
      .limit(1);
    if (duplicate) return NextResponse.json({ duplicate: duplicate.title });
  }

  const fallbackTitle = filename.replace(/\.[^.]+$/, "").trim() || filename;
  const id = crypto.randomUUID();
  const key = bookKey(id, filename);
  const storageId = await defaultId();
  const store = await storageFor(storageId);
  await getDb()
    .insert(books)
    .values({
      title: (body.title || "").trim() || fallbackTitle,
      author: (body.author || "").trim() || null,
      format,
      filename,
      storageId,
      fingerprint,
      id,
      fileKey: key,
      fileSize: Math.round(size),
      source: "upload",
      status: "uploading",
    });
  const uploadUrl = fingerprint ? undefined : await store.presignPut(key);

  return NextResponse.json({ bookId: id, key, uploadUrl, multipart: !!fingerprint });
}
