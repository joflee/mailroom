ALTER TABLE "quick_files" ADD COLUMN "filename" text;--> statement-breakpoint
ALTER TABLE "quick_files" ADD COLUMN "mime" text;--> statement-breakpoint
ALTER TABLE "quick_files" ADD COLUMN "size" integer DEFAULT 0 NOT NULL;