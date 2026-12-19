CREATE TABLE "mail_opens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"draft_id" uuid NOT NULL,
	"token" text NOT NULL,
	"account_id" uuid,
	"recipient" text,
	"subject" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"open_count" integer DEFAULT 0 NOT NULL,
	"first_opened_at" timestamp with time zone,
	"last_opened_at" timestamp with time zone,
	"last_client" text,
	CONSTRAINT "mail_opens_token_unique" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "mail_opens" ADD CONSTRAINT "mail_opens_draft_id_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_opens" ADD CONSTRAINT "mail_opens_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_opens_draft_idx" ON "mail_opens" USING btree ("draft_id");