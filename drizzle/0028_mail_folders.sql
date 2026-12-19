ALTER TABLE "accounts" ADD COLUMN "folders" jsonb;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "folders_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "folder" text;--> statement-breakpoint
CREATE INDEX "messages_folder_idx" ON "messages" USING btree ("account_id","folder") WHERE "messages"."folder" is not null;