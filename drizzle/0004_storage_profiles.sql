CREATE TABLE "storage_default" (
	"key" text PRIMARY KEY NOT NULL,
	"profile_id" uuid
);
--> statement-breakpoint
CREATE TABLE "storage_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"endpoint" text NOT NULL,
	"region" text NOT NULL,
	"bucket" text NOT NULL,
	"path_style" boolean NOT NULL,
	"credentials" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "storage_id" uuid;--> statement-breakpoint
ALTER TABLE "storage_default" ADD CONSTRAINT "storage_default_profile_id_storage_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."storage_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "books" ADD CONSTRAINT "books_storage_id_storage_profiles_id_fk" FOREIGN KEY ("storage_id") REFERENCES "public"."storage_profiles"("id") ON DELETE no action ON UPDATE no action;