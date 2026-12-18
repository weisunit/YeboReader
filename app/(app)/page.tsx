import { and, eq, isNull, isNotNull, lt, sql } from "drizzle-orm";
import { connection } from "next/server";
import { redirect } from "next/navigation";

import { getDb } from "@/lib/server/db";
import { books, progress } from "@/drizzle/schema";
import { storageFor } from "@/lib/server/storage-registry";
import { ShelfView, type ShelfItem } from "@/components/shelf/ShelfView";

export const metadata = { title: "书架" };
const PAGE_SIZE = 30;
type Params = Record<string, string | string[] | undefined>;

export default async function ShelfPage({ searchParams }: { searchParams: Promise<Params> }) {
  await connection();
  const params = await searchParams;
  const value = (key: string) => (typeof params[key] === "string" ? params[key].trim().slice(0, 200) : "");
  const q = value("q");
  const group = value("group");
  const view = value("view");
  const page = Math.min(100000, Math.max(1, parseInt(value("page"), 10) || 1));
  const active = isNull(books.trashedAt);
  const filters = and(
    view === "trash" ? isNotNull(books.trashedAt) : active,
    view === "favorite" ? eq(books.favorite, true) : undefined,
    view === "reading" ? lt(progress.percent, 1) : undefined,
    view === "finished" ? eq(progress.percent, 1) : undefined,
    group ? eq(books.collection, group) : undefined,
    q
      ? sql`strpos(lower(concat_ws(' ', ${books.title}, ${books.author}, ${books.filename})), lower(${q})) > 0`
      : undefined,
  );
  const db = getDb();
  // Leave potentially large TXT chapter indexes out of the shelf query.
  const selection = {
    id: books.id,
    title: books.title,
    author: books.author,
    format: books.format,
    status: books.status,
    fileSize: books.fileSize,
    storageId: books.storageId,
    coverKey: books.coverKey,
    favorite: books.favorite,
    collection: books.collection,
    filename: books.filename,
    percent: progress.percent,
    label: progress.label,
  };
  const latest = sql`${progress.updatedAt} desc nulls last, ${books.createdAt} desc, ${books.id}`;
  const [rows, groups, recent] = await Promise.all([
    db
      .select({ ...selection, count: sql<number>`count(*) over()`.mapWith(Number) })
      .from(books)
      .leftJoin(progress, eq(progress.bookId, books.id))
      .where(filters)
      .orderBy(view === "trash" ? sql`${books.trashedAt} desc, ${books.id}` : latest)
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db
      .selectDistinct({ name: books.collection })
      .from(books)
      .where(and(active, isNotNull(books.collection)))
      .orderBy(books.collection),
    !view && !q && !group && page === 1
      ? db
          .select(selection)
          .from(books)
          .innerJoin(progress, eq(progress.bookId, books.id))
          .where(and(active, eq(books.status, "ready"), lt(progress.percent, 1)))
          .orderBy(latest)
          .limit(1)
      : [],
  ]);
  if (!rows.length && page > 1) redirect("/?" + new URLSearchParams({ q, group, view }));
  const toItem = async ({
    coverKey,
    storageId,
    ...book
  }: Omit<(typeof rows)[number], "count">): Promise<ShelfItem> => ({
    ...book,
    format: book.format as ShelfItem["format"],
    coverUrl: coverKey
      ? await storageFor(storageId)
          .then((store) => store.presignGet(coverKey))
          .catch(() => null)
      : null,
  });
  const items = await Promise.all(rows.map(toItem));
  const current = recent[0]
    ? (items.find((item) => item.id === recent[0].id) ?? (await toItem(recent[0])))
    : null;
  return (
    <ShelfView
      items={items}
      current={current}
      groups={groups.flatMap((g) => (g.name ? [g.name] : []))}
      total={rows[0]?.count ?? 0}
      query={{ q, view, group, page }}
      pageSize={PAGE_SIZE}
    />
  );
}
