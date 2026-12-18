import { NextRequest, NextResponse } from "next/server";
import { eq, or, sql } from "drizzle-orm";

import { getDb } from "@/lib/server/db";
import { books, progress, type Locator } from "@/drizzle/schema";
import { jsonError, sameOrigin } from "@/lib/server/http";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  const bookId = req.nextUrl.searchParams.get("bookId") || "";
  if (!UUID_RE.test(bookId)) return jsonError(400, "invalid bookId");

  const [row] = await getDb().select().from(progress).where(eq(progress.bookId, bookId)).limit(1);
  return NextResponse.json(row ?? null);
}

/** Compare-and-swap prevents stale tabs from overwriting a newer position. */
export async function PUT(req: NextRequest) {
  if (!sameOrigin(req)) return jsonError(403, "cross-origin request rejected");
  let body: {
    bookId?: string;
    locator?: Locator;
    percent?: number;
    device?: string;
    base?: string | null;
    revision?: string;
    previous?: string;
    label?: string;
  };
  try {
    body = await req.json();
  } catch {
    return jsonError(400, "invalid request body");
  }
  const { bookId, locator, percent } = body;
  if (!bookId || !UUID_RE.test(bookId)) return jsonError(400, "invalid bookId");
  if (!locator || typeof locator !== "object") return jsonError(400, "invalid locator");
  const pct = Number(percent);
  if (!Number.isFinite(pct) || pct < 0 || pct > 1) return jsonError(400, "invalid percent");
  const device = typeof body.device === "string" ? body.device.slice(0, 100) : null;

  const [book] = await getDb().select({ id: books.id }).from(books).where(eq(books.id, bookId)).limit(1);
  if (!book) return jsonError(404, "book not found");

  const { base, revision } = body;
  if (!revision || !UUID_RE.test(revision) || (base !== null && (!base || !UUID_RE.test(base)))) {
    return jsonError(400, "invalid progress revision");
  }
  // The page may close after an in-flight write committed but before its response arrived.
  const previous = typeof body.previous === "string" && UUID_RE.test(body.previous) ? body.previous : null;
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 200) : null;
  const values = { locator, percent: pct, device, label, revision, updatedAt: new Date() };
  // Reopening at an unchanged position must not invalidate another reader.
  const unchanged = sql`${progress.locator} = excluded.locator and ${progress.percent} = excluded.percent`;
  const [written] = await getDb()
    .insert(progress)
    .values({ bookId, ...values })
    .onConflictDoUpdate({
      target: progress.bookId,
      set: {
        ...values,
        revision: sql`case when ${unchanged} then ${progress.revision} else excluded.revision end`,
      },
      // A lost response may cause a retry with the same revision.
      setWhere: or(
        unchanged,
        eq(progress.revision, revision),
        previous ? eq(progress.revision, previous) : undefined,
        base ? eq(progress.revision, base) : undefined,
      ),
    })
    .returning();
  if (!written) return jsonError(409, "progress changed on another device");
  return NextResponse.json({ revision: written.revision });
}
