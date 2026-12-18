import { bigint, boolean, index, jsonb, pgTable, real, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** TXT chapter index entry; start/end are BYTE offsets in the stored file. */
export interface Chapter {
  title: string;
  start: number;
  end: number;
}

/** Unified reading locator; shape depends on format (see docs §5). */
export type Locator =
  | { cfi: string } // EPUB
  | { page: number; fraction?: number } // PDF
  | { chapter: number; offset: number }; // TXT, offset in characters

export const storageProfiles = pgTable("storage_profiles", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  endpoint: text("endpoint").notNull(),
  region: text("region").notNull(),
  bucket: text("bucket").notNull(),
  pathStyle: boolean("path_style").notNull(),
  credentials: text("credentials").notNull(),
});

// One row, updated by atomic upsert. Null denotes the original environment storage.
export const storageDefault = pgTable("storage_default", {
  key: text("key").primaryKey(),
  profileId: uuid("profile_id").references(() => storageProfiles.id),
});

export const books = pgTable(
  "books",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    author: text("author"),
    filename: text("filename"),
    storageId: uuid("storage_id").references(() => storageProfiles.id),
    uploadId: text("upload_id"),
    fingerprint: text("fingerprint"),
    collection: text("collection"),
    favorite: boolean("favorite").notNull().default(false),
    trashedAt: timestamp("trashed_at", { withTimezone: true }),
    coverKey: text("cover_key"),
    /** 'epub' | 'pdf' | 'txt' */
    format: text("format").notNull(),
    fileKey: text("file_key").notNull(),
    fileSize: bigint("file_size", { mode: "number" }).notNull(),
    lang: text("lang"),
    /** 'upload' for M1; M2 adds url-import sources */
    source: text("source").notNull().default("upload"),
    /** TXT only: detected encoding of the stored bytes */
    encoding: text("encoding"),
    chapters: jsonb("chapters").$type<Chapter[]>(),
    /** 'uploading' | 'ready' | 'failed' */
    status: text("status").notNull().default("uploading"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("books_created_at_idx").on(t.createdAt)],
);

export const progress = pgTable("progress", {
  bookId: uuid("book_id")
    .primaryKey()
    .references(() => books.id, { onDelete: "cascade" }),
  revision: uuid("revision").notNull().defaultRandom(),
  label: text("label"),
  locator: jsonb("locator").$type<Locator>().notNull(),
  percent: real("percent").notNull().default(0),
  device: text("device"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Encrypted private source configs (M2), login throttle state, etc. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
});

export type Book = typeof books.$inferSelect;
export type Progress = typeof progress.$inferSelect;

export type Passage = { unit: number; start: number; quote: string };
export type Anchor = Locator | Passage;

export const annotations = pgTable(
  "annotations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    anchor: jsonb("anchor").$type<Anchor>().notNull(),
    label: text("label").notNull(),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("annotations_book_idx").on(t.bookId)],
);
export type Annotation = typeof annotations.$inferSelect;
