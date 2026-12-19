CREATE TYPE "public"."profile_kind" AS ENUM('business', 'personal');--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "kind" "profile_kind" DEFAULT 'business' NOT NULL;--> statement-breakpoint
INSERT INTO "companies" ("name", "slug", "kind", "tone_profile")
SELECT 'Personal', 'personal', 'personal', 'Casual and warm, like a person writing to friends, family or services. Not a business tone.'
WHERE NOT EXISTS (SELECT 1 FROM "companies" WHERE "kind" = 'personal');--> statement-breakpoint
UPDATE "companies" SET "kind" = 'personal' WHERE "slug" = 'personal';--> statement-breakpoint
UPDATE "accounts" SET "company_id" = (SELECT "id" FROM "companies" WHERE "kind" = 'personal' ORDER BY "created_at" LIMIT 1)
WHERE "is_personal" = true AND "company_id" IS NULL;
