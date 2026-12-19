CREATE TABLE "vendor_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"sender_key" text NOT NULL,
	"direction" text NOT NULL,
	"counterparty_name" text,
	"counterparty_tax_id" text,
	"currency" text,
	"category" text,
	"number_label" text,
	"confirmations" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "doc_texts" ADD COLUMN "method" text;--> statement-breakpoint
ALTER TABLE "doc_texts" ADD COLUMN "ocr_confidence" real;--> statement-breakpoint
ALTER TABLE "vendor_profiles" ADD CONSTRAINT "vendor_profiles_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_profiles_uq" ON "vendor_profiles" USING btree ("company_id","sender_key","direction");