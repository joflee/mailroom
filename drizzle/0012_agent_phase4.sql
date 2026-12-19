ALTER TABLE "agent_chat" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_memory" ADD COLUMN "evidence" text;--> statement-breakpoint
ALTER TABLE "agent_memory" ADD COLUMN "reviewed_at" timestamp with time zone;