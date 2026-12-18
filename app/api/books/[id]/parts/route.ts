import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { books } from "@/drizzle/schema";
import { getDb } from "@/lib/server/db";
import { sameOrigin, jsonError } from "@/lib/server/http";
import { storageFor } from "@/lib/server/storage-registry";
import { PART_SIZE, partBytes } from "@/lib/transfers";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return jsonError(403, "请求来源无效");
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
    return jsonError(400, "无效的上传请求");
  const db = getDb();
  const where = and(eq(books.id, id), eq(books.status, "uploading"), isNull(books.trashedAt));
  const [book] = await db.select().from(books).where(where);
  if (!book?.fingerprint || book.fingerprint !== body.fingerprint || book.fileKey === "pending")
    return jsonError(409, "请重新选择原文件");
  const { fileKey: key, fileSize: size } = book;
  const { beginUpload, abortUpload, uploadPartUrl, uploadedParts, finishUpload, objectExists } =
    await storageFor(book.storageId);
  const count = Math.ceil(size / PART_SIZE);
  let upload = book.uploadId;
  if (
    body.action === "sign" &&
    upload &&
    Number.isInteger(body.part) &&
    body.part >= 1 &&
    body.part <= count
  ) {
    return NextResponse.json({ url: await uploadPartUrl(key, upload, body.part) });
  }
  if (body.action !== "status" && body.action !== "complete") return jsonError(400, "无效的分片操作");
  if (upload && (await objectExists(key))) return NextResponse.json({ complete: true });
  let parts: Awaited<ReturnType<typeof uploadedParts>> = [];
  if (upload) {
    try {
      parts = await uploadedParts(key, upload);
    } catch (e) {
      if (!(e instanceof Error && e.name === "NoSuchUpload")) throw e;
      upload = null;
    }
  }
  if (!upload) {
    if (body.action === "complete") return jsonError(409, "上传已过期，请重新选择文件");
    upload = await beginUpload(key);
    const [claimed] = await db
      .update(books)
      .set({ uploadId: upload })
      .where(and(where, book.uploadId ? eq(books.uploadId, book.uploadId) : isNull(books.uploadId)))
      .returning();
    if (!claimed) {
      await abortUpload(key, upload);
      return jsonError(409, "另一个窗口正在上传");
    }
  }
  const valid = parts
    .flatMap((p) =>
      p.ETag && p.PartNumber && p.PartNumber <= count && p.Size === partBytes(size, p.PartNumber)
        ? [{ PartNumber: p.PartNumber, ETag: p.ETag }]
        : [],
    )
    .sort((a, b) => a.PartNumber - b.PartNumber);
  if (body.action === "status") return NextResponse.json({ done: valid.map((p) => p.PartNumber) });
  if (valid.length !== count || valid.some((p, i) => p.PartNumber !== i + 1))
    return jsonError(409, "分片不完整，请重新选择文件续传");
  await finishUpload(key, upload, valid);
  return NextResponse.json({ complete: true });
}
