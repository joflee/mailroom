"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Loader2, PenLine, RefreshCw, Sparkles } from "lucide-react";

type Data = { summary: string; keyPoints: string[]; status: string; nextStep: string; replyInstruction: string; openQuestions: string[] };
type State =
  | { s: "loading" }
  | { s: "none"; count: number }
  | { s: "building" }
  | { s: "ok"; data: Data; stale: boolean; count: number }
  | { s: "error"; msg: string }
  | { s: "no_ai" };

/** Asks the reply box below to draft a reply with this instruction. */
export function askReply(instruction: string) {
  window.dispatchEvent(new CustomEvent("reply:ai", { detail: instruction }));
  document.getElementById("reply")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * "What happened so far" for a long conversation or a customer: summary, key points, open questions
 * and the next step — built by AI once, then reused until new mail arrives.
 */
export function AiOverview({ thread, contact, auto, canReply = false, title = "AI overview" }: { thread?: string; contact?: string; auto: boolean; canReply?: boolean; title?: string }) {
  const q = thread ? `thread=${thread}` : `contact=${encodeURIComponent(contact ?? "")}`;
  const [st, setSt] = useState<State>({ s: "loading" });
  // open by default; if you fold it once it stays folded (this device)
  const [open, setOpenState] = useState(() => {
    try {
      return typeof window === "undefined" || localStorage.getItem("overviewOpen") !== "0";
    } catch {
      return true;
    }
  });
  const setOpen = (fn: (v: boolean) => boolean) =>
    setOpenState((v) => {
      const next = fn(v);
      try {
        localStorage.setItem("overviewOpen", next ? "1" : "0");
      } catch {}
      return next;
    });

  const build = useCallback(async () => {
    setSt({ s: "building" });
    try {
      const r = await fetch(`/api/overview?${q}`, { method: "POST" });
      const j = await r.json();
      if (!r.ok) return setSt({ s: "error", msg: j.error ?? "Something went wrong." });
      if (j.status === "no_ai") return setSt({ s: "no_ai" });
      setSt({ s: "ok", data: j.data, stale: j.stale, count: j.count });
    } catch {
      setSt({ s: "error", msg: "Couldn't reach the server." });
    }
  }, [q]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const r = await fetch(`/api/overview?${q}`).catch(() => null);
      const j = r?.ok ? await r.json() : null;
      if (!alive) return;
      if (j?.status === "ok") {
        setSt({ s: "ok", data: j.data, stale: j.stale, count: j.count });
        if (j.stale && auto) void build(); // new mail since — refresh quietly
      } else if (auto) void build();
      else setSt({ s: "none", count: j?.count ?? 0 });
    })();
    return () => {
      alive = false;
    };
  }, [q, auto, build]);

  if (st.s === "no_ai") return null;

  const shell = "mt-4 rounded-2xl border border-accent/20 bg-accent-soft/60 px-4 py-3";
  if (st.s === "loading") return null;
  if (st.s === "none")
    return (
      <button onClick={build} className="btn-ghost mt-4 border border-line text-[0.8125rem]">
        <Sparkles className="size-4 text-accent" /> {title}: what happened so far
      </button>
    );
  if (st.s === "building")
    return (
      <div className={`${shell} flex items-center gap-2 text-sm text-muted`}>
        <Loader2 className="size-4 animate-spin text-accent" /> {thread ? "Reading the whole conversation…" : "Reading all mail with this customer…"}
      </div>
    );
  if (st.s === "error")
    return (
      <div className={`${shell} flex items-center gap-2 text-sm`}>
        <span className="flex-1 text-danger">{st.msg}</span>
        <button onClick={build} className="btn-ghost min-h-9 text-[0.8125rem]">Try again</button>
      </div>
    );

  const d = st.data;
  return (
    <section className={shell} aria-label={title}>
      <div className="flex items-center gap-2">
        <Sparkles className="size-4 shrink-0 text-accent" />
        <button onClick={() => setOpen((v) => !v)} className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left text-[0.8125rem] font-semibold" aria-expanded={open}>
          <span className="shrink-0 whitespace-nowrap">{title}</span>
          {d.status && <span className="chip min-w-0 truncate bg-surface text-muted">{d.status}</span>}
          <ChevronDown className={`ml-auto size-4 text-faint transition ${open ? "rotate-180" : ""}`} />
        </button>
        <button onClick={build} className="icon-btn size-9" aria-label="Refresh overview" title={st.stale ? "New mail since — refresh" : "Refresh"}>
          <RefreshCw className={`size-4 ${st.stale ? "text-accent" : "text-faint"}`} />
        </button>
      </div>
      {open && (
        <div className="mt-1 space-y-3 text-[0.875rem] leading-relaxed">
          <p>{d.summary}</p>
          {d.keyPoints.length > 0 && (
            <div>
              <h3 className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Key points</h3>
              <ul className="list-disc space-y-0.5 pl-5">
                {d.keyPoints.map((k, i) => (
                  <li key={i}>{k}</li>
                ))}
              </ul>
            </div>
          )}
          {d.openQuestions.length > 0 && (
            <div>
              <h3 className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Not answered yet</h3>
              <ul className="list-disc space-y-0.5 pl-5">
                {d.openQuestions.map((k, i) => (
                  <li key={i}>{k}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="rounded-xl bg-surface px-3 py-2">
            <h3 className="text-xs font-semibold tracking-wide text-accent uppercase">Next step</h3>
            <p className="mt-0.5">{d.nextStep}</p>
            {canReply && d.replyInstruction && (
              <button onClick={() => askReply(d.replyInstruction)} className="btn mt-2 min-h-9 text-[0.8125rem]">
                <PenLine className="size-4" /> Write this reply
              </button>
            )}
          </div>
          {st.stale && <p className="text-xs text-faint">New mail arrived since this overview — tap refresh to update it.</p>}
        </div>
      )}
    </section>
  );
}
