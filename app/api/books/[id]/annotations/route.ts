import { and, desc, eq, isNull } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { annotations, books, type Anchor } from "@/drizzle/schema";
import { getDb } from "@/lib/server/db";
import { jsonError, sameOrigin } from "@/lib/server/http";

type Context = { params: Promise<{ id: string }> };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const index = (n: number) => Number.isSafeInteger(n) && n >= 0;

function valid(anchor: Anchor, format: string) {
  if (!anchor || typeof anchor !== "object") return false;
  if ("unit" in anchor)
    return (
      index(anchor.unit) &&
      index(anchor.start) &&
      typeof anchor.quote === "string" &&
      !!anchor.quote.trim() &&
      anchor.quote.length <= 4000
    );
  if (format === "epub")
    return "cfi" in anchor && typeof anchor.cfi === "string" && anchor.cfi.startsWith("epubcfi(");
  if (format === "pdf")
    return (
      "page" in anchor &&
      index(anchor.page) &&
      anchor.page > 0 &&
      (anchor.fraction === undefined ||
        (Number.isFinite(anchor.fraction) && anchor.fraction >= 0 && anchor.fraction <= 1))
    );
  return "chapter" in anchor && index(anchor.chapter) && index(anchor.offset);
}

export async function GET(_: NextRequest, ctx: Context) {
  const { id } = await ctx.params;
  if (!uuid.test(id)) return jsonError(400, "书籍编号无效");
  return NextResponse.json(
    await getDb()
      .select()
      .from(annotations)
      .where(eq(annotations.bookId, id))
      .orderBy(desc(annotations.createdAt)),
  );
}

async function write(req: NextRequest, ctx: Context) {
  if (!sameOrigin(req)) return jsonError(403, "请求来源无效");
  const { id } = await ctx.params;
  const db = getDb();
  if (!uuid.test(id)) return jsonError(400, "书籍编号无效");
  const [book] = await db
    .select({ format: books.format })
    .from(books)
    .where(and(eq(books.id, id), isNull(books.trashedAt), eq(books.status, "ready")));
  if (!book) return jsonError(404, "书籍不存在");
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonError(400, "请求无效");
  const { anchor, label, note } = body;
  if (req.method !== "DELETE" && (typeof note !== "string" || note.length > 10000))
    return jsonError(400, "笔记最多 10000 字");
  if (req.method === "POST") {
    if (!valid(anchor, book.format) || typeof label !== "string" || JSON.stringify(anchor).length > 20000)
      return jsonError(400, "阅读位置无效");
    const [created] = await db
      .insert(annotations)
      .values({ bookId: id, anchor, label: label.slice(0, 200), note })
      .returning();
    return NextResponse.json(created);
  }
  if (!uuid.test(body.id)) return jsonError(400, "标注编号无效");
  const where = and(eq(annotations.bookId, id), eq(annotations.id, body.id));
  const [row] =
    req.method === "DELETE"
      ? await db.delete(annotations).where(where).returning()
      : await db.update(annotations).set({ note }).where(where).returning();
  return row ? NextResponse.json(row) : jsonError(404, "记录不存在，请刷新");
}
export { write as POST, write as PATCH, write as DELETE };
