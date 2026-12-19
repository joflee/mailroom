ALTER TABLE "tasks" ADD COLUMN "done_by" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "done_note" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "done_message_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_done_message_id_messages_id_fk" FOREIGN KEY ("done_message_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;