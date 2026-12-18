import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { getDb } from "@/lib/server/db";
import { books, progress, type Chapter, type Locator } from "@/drizzle/schema";
import { THEMES } from "@/lib/client/reader-theme";
import { ReaderHost, type HostBook } from "@/components/reader/ReaderHost";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata = { title: "阅读" };

/**
 * Paints the saved theme before hydration, so a night-mode reader is not
 * flashed a white page while the client bundle loads. Must agree with
 * ReaderHost's storage keys and with THEMES.
 */
const THEME_BOOT = `try{var s=JSON.parse(localStorage.getItem("readers:settings")||"{}"),t=s.theme||localStorage.getItem("readers:theme"),c=${JSON.stringify(
  Object.fromEntries(Object.entries(THEMES).map(([key, value]) => [key, value.bg])),
)}[t];if(c){document.documentElement.style.backgroundColor=c;document.documentElement.style.colorScheme=t==="night"?"dark":"light";if(document.body)document.body.style.backgroundColor=c;}}catch(e){}`;

export default async function ReadPage({
  params,
}: {
  params: Promise<{ bookId: string }>;
}) {
  await connection();
  const { bookId } = await params;
  if (!UUID_RE.test(bookId)) notFound();

  const [row] = await getDb()
    .select({ book: books, prog: progress })
    .from(books)
    .leftJoin(progress, eq(progress.bookId, books.id))
    .where(eq(books.id, bookId))
    .limit(1);

  if (!row || row.book.trashedAt || row.book.status !== "ready") notFound();

  const book: HostBook = {
    id: row.book.id,
    title: row.book.title,
    format: row.book.format as HostBook["format"],
    encoding: row.book.encoding,
    chapters: (row.book.chapters ?? null) as Chapter[] | null,
  };

  const initialProgress = row.prog
    ? { revision: row.prog.revision, locator: row.prog.locator as Locator, percent: row.prog.percent }
    : null;

  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      <ReaderHost book={book} initialProgress={initialProgress} />
    </>
  );
}
