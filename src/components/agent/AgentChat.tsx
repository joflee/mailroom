"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp, BookmarkPlus, Bot, FilePenLine, Loader2, Plus, Sparkles, Wrench } from "lucide-react";
import { VoiceButton } from "../reply/VoiceButton";

type Line = { role: "user" | "assistant"; text: string; tools: string[]; drafts?: { messageId: string; subject: string | null; to: string | null }[]; notes?: string[]; error?: string };

const SUGGESTIONS = ["What came in today?", "Show pending client replies", "Which new leads came in this week?", "Which projects are waiting for my reply?"];

/** Very small, safe markdown: **bold**, bullet lines, line breaks. */
function Md({ text }: { text: string }) {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let list: ReactNode[] = [];
  const inline = (s: string, k: string) =>
    s.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g).map((part, i) =>
      part.startsWith("**") && part.endsWith("**") ? (
        <strong key={`${k}-${i}`}>{part.slice(2, -2)}</strong>
      ) : part.length > 2 && part.startsWith("*") && part.endsWith("*") ? (
        <em key={`${k}-${i}`} className="text-muted not-italic">{part.slice(1, -1)}</em>
      ) : (
        <span key={`${k}-${i}`}>{part}</span>
      ),
    );
  const flush = () => {
    if (list.length) out.push(<ul key={`ul-${out.length}`} className="my-1.5 list-disc space-y-1 pl-5">{list}</ul>);
    list = [];
  };
  lines.forEach((l, i) => {
    const m = l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (m) list.push(<li key={i}>{inline(m[1], `l${i}`)}</li>);
    else {
      flush();
      if (l.trim()) out.push(<p key={i} className="my-1">{inline(l, `p${i}`)}</p>);
    }
  });
  flush();
  return <div className="text-[0.9062rem] leading-relaxed">{out}</div>;
}

export function AgentChat({ initial, conversationId: startId, ask: firstAsk = "" }: { initial: Line[]; conversationId: string | null; ask?: string }) {
  const router = useRouter();
  const [lines, setLines] = useState<Line[]>(initial);
  const [conversationId, setConversationId] = useState<string | null>(startId);
  const [input, setInput] = useState(firstAsk);
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // braces matter: scrollIntoView returns a Promise in new Chrome, and an effect may only return a clean-up function
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [lines, activity]);

  async function ask(text: string) {
    if (!text.trim() || busy) return;
    setInput("");
    setBusy(true);
    setActivity("Thinking…");
    setLines((l) => [...l, { role: "user", text, tools: [] }, { role: "assistant", text: "", tools: [] }]);
    const update = (fn: (a: Line) => Line) => setLines((l) => [...l.slice(0, -1), fn(l[l.length - 1])]);
    try {
      const res = await fetch("/api/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId, text }) });
      const cid = res.headers.get("x-conversation-id");
      if (cid && cid !== conversationId) {
        setConversationId(cid);
        window.history.replaceState(null, "", `/agent?c=${cid}`);
      }
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        update((a) => ({ ...a, error: j.error || "Something went wrong" }));
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const raw = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!raw.trim()) continue;
          const e = JSON.parse(raw);
          if (e.type === "text" && e.delta) {
            setActivity(null);
            update((a) => ({ ...a, text: a.text + e.delta }));
          } else if (e.type === "tool") {
            setActivity(e.label + "…");
            update((a) => ({ ...a, tools: [...a.tools, e.label] }));
          } else if (e.type === "draft") update((a) => ({ ...a, drafts: [...(a.drafts ?? []), e] }));
          else if (e.type === "memory") update((a) => ({ ...a, notes: [...(a.notes ?? []), e.note] }));
          else if (e.type === "error") update((a) => ({ ...a, error: e.message }));
        }
      }
    } catch {
      update((a) => ({ ...a, error: "Connection lost. Try again." }));
    } finally {
      setBusy(false);
      setActivity(null);
      router.refresh();
    }
  }

  return (
    <div className="flex min-h-[calc(100dvh-140px)] flex-col md:min-h-[calc(100dvh-110px)]">
      <div className="flex-1 space-y-5 pb-6">
        {lines.length === 0 && (
          <div className="flex flex-col items-center pt-10 text-center">
            <span className="mb-4 inline-flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
              <Bot className="size-7" />
            </span>
            <p className="text-lg font-semibold">Ask about your mail</p>
            <p className="mt-1 max-w-sm text-sm text-muted">I can find mail, sum up the day, and write drafts — you always send them yourself.</p>
            <div className="mt-5 flex max-w-lg flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => ask(s)} className="rounded-full border border-line px-3.5 py-2 text-[0.8125rem] transition hover:bg-surface-2">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {lines.map((l, i) =>
          l.role === "user" ? (
            <div key={i} className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-br-md bg-accent-fill px-4 py-2.5 text-[0.9062rem] whitespace-pre-wrap text-accent-fg">{l.text}</div>
            </div>
          ) : (
            <div key={i} className="flex gap-3">
              <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                <Sparkles className="size-4" />
              </span>
              <div className="min-w-0 flex-1 space-y-2">
                {l.tools.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {[...new Set(l.tools)].map((t) => (
                      <span key={t} className="chip bg-surface-2 text-muted">
                        <Wrench className="size-3" /> {t}
                      </span>
                    ))}
                  </div>
                )}
                {l.text && <Md text={l.text} />}
                {l.drafts?.map((d) => (
                  <Link key={d.messageId} href={`/m/${d.messageId}#reply`} className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3 transition hover:bg-surface-2">
                    <FilePenLine className="size-5 text-accent" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">Draft ready — open to check and send</span>
                      <span className="block truncate text-xs text-muted">
                        Re: {d.subject} {d.to ? `· to ${d.to}` : ""}
                      </span>
                    </span>
                  </Link>
                ))}
                {l.notes?.map((n) => (
                  <Link key={n} href="/learned" className="flex items-center gap-2 rounded-xl bg-priority-bg px-3 py-2 text-[0.8125rem] text-priority-fg">
                    <BookmarkPlus className="size-4 shrink-0" /> <span className="flex-1">Note waiting for your approval: “{n}”</span> <span className="font-medium">Review</span>
                  </Link>
                ))}
                {l.error && <p className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">{l.error}</p>}
                {busy && i === lines.length - 1 && activity && (
                  <p className="flex items-center gap-2 text-[0.8125rem] text-muted">
                    <Loader2 className="size-3.5 animate-spin" /> {activity}
                  </p>
                )}
              </div>
            </div>
          ),
        )}
        <div ref={endRef} />
      </div>

      <form
        className="sticky bottom-[calc(env(safe-area-inset-bottom,0px)+64px)] z-10 md:bottom-3"
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
      >
        <div className="flex items-end gap-2 rounded-2xl border border-line bg-surface p-2 shadow-soft">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                ask(input);
              }
            }}
            rows={1}
            placeholder="e.g. Send Sarah our company profile and rate card"
            aria-label="Ask the assistant"
            className="max-h-40 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-[0.9375rem] outline-none placeholder:text-faint"
          />
          <VoiceButton onText={(t) => setInput((v) => (v ? `${v} ${t}` : t))} />
          <button className="btn size-10 px-0" disabled={busy || !input.trim()} aria-label="Send question">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-5" />}
          </button>
        </div>
      </form>
    </div>
  );
}

export function NewChatLink() {
  return (
    <a href="/agent?new=1" className="btn-ghost text-[0.8125rem]">
      <Plus className="size-4" /> New chat
    </a>
  );
}
