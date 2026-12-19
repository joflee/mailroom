ALTER TYPE "public"."mail_provider" ADD VALUE 'zoho_mcp';--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "zoho" jsonb;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "zoho_cursor" bigint;