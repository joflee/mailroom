ALTER TABLE "hide_rules" ADD COLUMN "mode" text DEFAULT 'quiet' NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "blocked" boolean DEFAULT false NOT NULL;