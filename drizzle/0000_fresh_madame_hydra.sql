CREATE TABLE "books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"author" text,
	"cover_key" text,
	"format" text NOT NULL,
	"file_key" text NOT NULL,
	"file_size" bigint NOT NULL,
	"lang" text,
	"source" text DEFAULT 'upload' NOT NULL,
	"encoding" text,
	"chapters" jsonb,
	"status" text DEFAULT 'uploading' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "progress" (
	"book_id" uuid PRIMARY KEY NOT NULL,
	"locator" jsonb NOT NULL,
	"percent" real DEFAULT 0 NOT NULL,
	"device" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "books_created_at_idx" ON "books" USING btree ("created_at");