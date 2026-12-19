import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { runAgentTurn } from "@/lib/agent/run";
import type { AgentEvent } from "@/lib/agent/tools";

export const maxDuration = 300;

/** One chat turn, streamed back as newline-delimited JSON events. */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const body = (await req.json().catch(() => ({}))) as { conversationId?: string; text?: string };
  const text = String(body.text ?? "").trim().slice(0, 4000);
  if (!text) return jsonError("Type a question");
  const conversationId = isUuid(body.conversationId) ? body.conversationId : randomUUID();

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // the browser may have gone away; the turn still finishes and is saved
      const emit = (e: AgentEvent) => {
        try {
          controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
        } catch {}
      };
      emit({ type: "text", delta: "" });
      try {
        await runAgentTurn({ viewer: user, userId: user.id, conversationId, text, emit });
      } catch (err) {
        console.error("[agent]", err);
        emit({ type: "error", message: "Something went wrong talking to the AI. Try again." });
      }
      emit({ type: "done" });
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-conversation-id": conversationId } });
}
