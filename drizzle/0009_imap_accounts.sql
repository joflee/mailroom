CREATE TYPE "public"."mail_provider" AS ENUM('gmail', 'imap');--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "refresh_token_enc" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "provider" "mail_provider" DEFAULT 'gmail' NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "imap" jsonb;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "password_enc" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "imap_uid_validity" bigint;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "imap_last_uid" bigint;