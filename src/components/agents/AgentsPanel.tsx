"use client";

import { useActionState, useState } from "react";
import { Check, ChevronDown, Copy, KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { createAgentToken, revokeAgentToken, type TokenState } from "@/app/(app)/agents/actions";
import { AGENTS, type AgentDef } from "./agentList";

type Tok = { id: string; agent: string; scope: string; prefix: string; lastUsedAt: string | null; createdAt: string };

const SCOPES = [
  { key: "read", label: "Read only", hint: "Search and read mail, tasks, contacts, companies" },
  { key: "draft", label: "Read + draft", hint: "Also write drafts, pin, snooze, label, tasks & follow-ups" },
  { key: "send", label: "Read, draft + send", hint: "Can also send replies (rules still checked)" },
  { key: "manage", label: "Full control", hint: "Also billing (read and change), new mail, delete & clean up, contacts, companies, inboxes, settings" },
] as const;

function online(t: Tok) {
  return !!t.lastUsedAt && Date.now() - new Date(t.lastUsedAt).getTime() < 15 * 60_000;
}

function CopyBlock({ code }: { code: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-xl bg-side-bg p-3 pr-12 text-[0.75rem] leading-relaxed text-side-fg">{code}</pre>
      <button
        type="button"
        onClick={async () => {
          await navigator.clipboard.writeText(code);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
        className="absolute top-2 right-2 inline-flex size-8 items-center justify-center rounded-lg bg-white/10 text-side-fg hover:bg-white/20"
        aria-label="Copy"
      >
        {done ? <Check className="size-4" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

function AgentRow({ a, tokens, mcpUrl, isOwner }: { a: AgentDef; tokens: Tok[]; mcpUrl: string; isOwner: boolean }) {
  const [state, action, pending] = useActionState<TokenState, FormData>(createAgentToken, undefined);
  const [scope, setScope] = useState<string>("draft");
  const mine = tokens.filter((t) => t.agent === a.key);
  const isOnline = mine.some(online);
  return (
    <details className="group rounded-2xl border border-line bg-surface open:shadow-soft">
      <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-4 [&::-webkit-details-marker]:hidden">
        <span className="inline-flex size-10 items-center justify-center rounded-xl text-[1.0625rem] font-bold text-white" style={{ background: a.color }} aria-hidden>
          {a.mark}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{a.name}</span>
          {mine.length > 0 && (
            <span className={`flex items-center gap-1.5 text-[0.8125rem] ${isOnline ? "text-ok" : "text-muted"}`}>
              <span className={`size-1.5 rounded-full ${isOnline ? "bg-ok" : "bg-faint"}`} />
              {isOnline ? "online" : `${mine.length} connection${mine.length > 1 ? "s" : ""}`}
            </span>
          )}
        </span>
        <ChevronDown className="size-4 text-faint transition group-open:rotate-180" />
      </summary>

      <div className="space-y-4 border-t border-line px-4 py-4">
        {state?.token && state.agent === a.key ? (
          <div className="space-y-3">
            <p className="flex items-start gap-2 rounded-xl bg-ok-soft px-3 py-2 text-sm text-ok">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" /> Token created. Copy the setup now — the token is shown only once.
            </p>
            <p className="text-[0.8125rem] text-muted">{a.where}</p>
            {a.snippet(mcpUrl, state.token).map((s, i) => (
              <CopyBlock key={i} code={s.code} />
            ))}
            {a.note && <p className="text-xs text-faint">{a.note}</p>}
          </div>
        ) : (
          <form action={action} className="space-y-3">
            <input type="hidden" name="agent" value={a.key} />
            <input type="hidden" name="scope" value={scope} />
            <fieldset>
              <legend className="label">What may {a.name} do?</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {SCOPES.filter((s) => (s.key !== "send" && s.key !== "manage") || isOwner).map((s) => (
                  <label key={s.key} className={`cursor-pointer rounded-xl border p-3 text-sm transition ${scope === s.key ? "border-accent bg-accent-soft" : "border-line hover:bg-surface-2"}`}>
                    <input type="radio" name="scope-pick" value={s.key} checked={scope === s.key} onChange={() => setScope(s.key)} className="sr-only" />
                    <span className="block font-medium">{s.label}</span>
                    <span className="block text-xs text-muted">{s.hint}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {state?.error && <p className="text-sm text-danger" role="alert">{state.error}</p>}
            <button className="btn" disabled={pending}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />} Create token & show setup
            </button>
          </form>
        )}

        {mine.length > 0 && (
          <ul className="divide-y divide-line rounded-xl border border-line text-sm">
            {mine.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-3 py-2">
                <span className={`size-2 rounded-full ${online(t) ? "bg-ok" : "bg-faint"}`} />
                <span className="font-mono text-xs">{t.prefix}…</span>
                <span className="chip bg-surface-2 text-muted">{t.scope}</span>
                <span className="flex-1 text-xs text-faint">{t.lastUsedAt ? `used ${new Date(t.lastUsedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : "not used yet"}</span>
                <form action={revokeAgentToken}>
                  <input type="hidden" name="id" value={t.id} />
                  <button className="btn-ghost min-h-8 px-2.5 text-xs text-danger">Revoke</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

export function AgentsPanel({ tokens, mcpUrl, isOwner }: { tokens: Tok[]; mcpUrl: string; isOwner: boolean }) {
  const used = new Set(tokens.map((t) => t.agent));
  const [tab, setTab] = useState<"yours" | "all">(used.size ? "yours" : "all");
  const list = tab === "yours" ? AGENTS.filter((a) => used.has(a.key)) : AGENTS;
  return (
    <div>
      <div role="tablist" className="mb-4 flex gap-5 border-b border-line">
        {(
          [
            ["yours", "Your agents", AGENTS.filter((a) => used.has(a.key)).length],
            ["all", "All agents", null],
          ] as const
        ).map(([k, label, n]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`-mb-px flex items-center gap-2 border-b-2 pb-2.5 text-sm font-medium ${tab === k ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg"}`}
          >
            {label}
            {n !== null && <span className="rounded-full bg-surface-2 px-1.5 text-xs text-muted">{n}</span>}
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">No agent connected yet. Open “All agents” and pick one.</p>
      ) : (
        <div className="space-y-2.5">
          {list.map((a) => (
            <AgentRow key={a.key} a={a} tokens={tokens} mcpUrl={mcpUrl} isOwner={isOwner} />
          ))}
        </div>
      )}
    </div>
  );
}
