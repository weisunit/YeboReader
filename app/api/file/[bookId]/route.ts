import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";

import { getDb } from "@/lib/server/db";
import { books, progress } from "@/drizzle/schema";
import { jsonError } from "@/lib/server/http";
import { storageFor } from "@/lib/server/storage-registry";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Issues a short-lived presigned read URL; the reader fetches storage directly. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ bookId: string }> }) {
  const { bookId } = await ctx.params;
  if (!UUID_RE.test(bookId)) return jsonError(400, "invalid book id");

  const [book] = await getDb().select().from(books).where(eq(books.id, bookId)).limit(1);
  if (!book || book.trashedAt) return jsonError(404, "book not found");
  if (book.status !== "ready") return jsonError(409, "book is not ready");

  const url = await (await storageFor(book.storageId)).presignGet(book.fileKey);
  if (_req.nextUrl.searchParams.has("offline")) {
    const [position] = await getDb()
      .select({ revision: progress.revision, locator: progress.locator, percent: progress.percent })
      .from(progress)
      .where(eq(progress.bookId, bookId));
    const { id, title, format, encoding, chapters } = book;
    return NextResponse.json(
      {
        url,
        size: book.fileSize,
        book: { id, title, format, encoding, chapters },
        progress: position ?? null,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return NextResponse.json({ url, size: book.fileSize, format: book.format, title: book.title });
}
