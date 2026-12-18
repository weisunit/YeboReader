ALTER TABLE "books" ADD COLUMN "filename" text;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "collection" text;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "favorite" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "trashed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "progress" ADD COLUMN "revision" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "progress" ADD COLUMN "label" text;