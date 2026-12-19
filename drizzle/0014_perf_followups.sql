DROP INDEX "messages_thread_idx";--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "follow_up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "follow_up_state" text;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "last_incoming_id" uuid;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "message_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_chat_conv_idx" ON "agent_chat" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "attachments_message_idx" ON "attachments" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "drafts_msg_status_idx" ON "drafts" USING btree ("message_id","status");--> statement-breakpoint
CREATE INDEX "drafts_user_status_idx" ON "drafts" USING btree ("created_by_user_id","status");--> statement-breakpoint
CREATE INDEX "drafts_sched_idx" ON "drafts" USING btree ("scheduled_at") WHERE "drafts"."status" = 'scheduled';--> statement-breakpoint
CREATE INDEX "drafts_follow_up_idx" ON "drafts" USING btree ("follow_up_at") WHERE "drafts"."follow_up_state" is not null;--> statement-breakpoint
CREATE INDEX "messages_thread_recv_idx" ON "messages" USING btree ("thread_id","received_at");--> statement-breakpoint
CREATE INDEX "messages_unread_idx" ON "messages" USING btree ("account_id") WHERE not "messages"."is_read" and not "messages"."is_outgoing" and not "messages"."hidden";--> statement-breakpoint
CREATE INDEX "thread_status_snoozed_idx" ON "thread_status" USING btree ("snoozed_until") WHERE "thread_status"."snoozed_until" is not null;--> statement-breakpoint
CREATE INDEX "threads_last_incoming_idx" ON "threads" USING btree ("last_incoming_id");--> statement-breakpoint
UPDATE "threads" t SET "message_count" = c.n FROM (SELECT thread_id, count(*)::int n FROM messages GROUP BY thread_id) c WHERE c.thread_id = t.id;--> statement-breakpoint
UPDATE "threads" t SET "last_incoming_id" = l.id FROM (SELECT DISTINCT ON (thread_id) thread_id, id FROM messages WHERE is_outgoing = false ORDER BY thread_id, received_at DESC) l WHERE l.thread_id = t.id;
