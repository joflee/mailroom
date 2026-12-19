import Link from "next/link";
import { BookOpenCheck, Bot, Settings } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { recentConversations, transcript } from "@/lib/agent/transcript";
import { AgentChat, NewChatLink } from "@/components/agent/AgentChat";
import { aiEnabled } from "@/lib/settings";
import { db, schema } from "@/db";
import { count, eq } from "drizzle-orm";

export default async function AgentPage({ searchParams }: PageProps<"/agent">) {
  const user = await requireUser();
  const sp = await searchParams;
  const convs = await recentConversations(user.id);
  const wanted = typeof sp.c === "string" && /^[0-9a-f-]{36}$/i.test(sp.c) ? sp.c : null;
  const conversationId = sp.new ? null : (wanted ?? convs[0]?.id ?? null);
  const lines = conversationId ? await transcript(user.id, conversationId) : [];
  const [{ n: proposed }] = await db.select({ n: count() }).from(schema.agentMemory).where(eq(schema.agentMemory.status, "proposed"));
  const ai = await aiEnabled();

  return (
    <div className="mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] md:px-8 md:pt-3.5">
      <div className="mb-4 flex flex-wrap items-center gap-2 md:pr-14">
        <h1 className="flex-1 text-[1.375rem] leading-tight font-bold tracking-tight md:text-[1.25rem]">Ask AI</h1>
        <Link href="/learned" className="btn-ghost text-[0.8125rem]">
          <BookOpenCheck className="size-4" /> What I learned{proposed ? <span className="rounded-full bg-priority-bg px-1.5 text-xs text-priority-fg">{proposed}</span> : null}
        </Link>
        <NewChatLink />
      </div>
      {convs.length > 1 && (
        <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1 md:-mx-8 md:px-8 [&::-webkit-scrollbar]:hidden">
          {convs.slice(0, 8).map((c) => (
            <Link key={c.id} href={`/agent?c=${c.id}`} className={`shrink-0 truncate rounded-full border px-3 py-1.5 text-xs ${c.id === conversationId ? "border-accent bg-accent-soft text-accent" : "border-line text-muted hover:text-fg"}`} style={{ maxWidth: 220 }}>
              {c.first || "Chat"}
            </Link>
          ))}
        </div>
      )}
      {!ai ? (
        <div className="card flex flex-col items-center px-6 py-14 text-center">
          <span className="mb-4 inline-flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <Bot className="size-7" />
          </span>
          <p className="text-lg font-semibold">AI assistant is off</p>
          <p className="mt-1 max-w-sm text-sm text-muted">
            Add your Anthropic API key in Settings, then ask things like “Which new leads came in today?”, “Show pending replies”, “Send Sarah the revised quote”.
          </p>
          <Link href="/settings" className="btn mt-5">
            <Settings className="size-4" /> Open Settings
          </Link>
        </div>
      ) : (
        <AgentChat key={conversationId ?? "new"} initial={lines} conversationId={conversationId} ask={typeof sp.q === "string" ? sp.q.slice(0, 500) : ""} />
      )}
    </div>
  );
}
