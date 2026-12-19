"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AtSign, Bell, Bot, Building2, Clock3, CornerDownLeft, Inbox, ListTodo, Loader2, Mail, PenLine, Pin, Search, Send, Settings, Signature, Sparkles, Tag, Tags, User, UserRound, Users, AlarmClock, CheckCheck,
} from "lucide-react";
import type { NavData } from "./AppNav";
import { formatWhen } from "./labels";

type Item = { key: string; group: string; label: string; hint?: string; icon: typeof Mail; href?: string; run?: () => void };
type Remote = {
  mails: { id: string; subject: string | null; from: string | null; at: string; where: string | null; summary: string | null }[];
  contacts: { email: string; name: string | null; location: string | null }[];
  tasks: { id: string; title: string; due: string | null; messageId: string | null }[];
};

const PAGES: [string, string, typeof Mail, string?][] = [
  ["Inbox", "/", Inbox],
  ["All mail", "/?view=all", CheckCheck],
  ["Sent", "/sent", Send],
  ["Tasks", "/tasks", ListTodo],
  ["Follow-ups", "/followups", Bell],
  ["Contacts", "/contacts", Users],
  ["Pinned", "/?view=pinned", Pin],
  ["Snoozed", "/?view=snoozed", AlarmClock],
  ["Scheduled", "/scheduled", Clock3],
  ["Promotions", "/?view=hidden", Tag],
  ["Ask AI", "/agent", Bot],
  ["Profile", "/profile", UserRound],
  ["Signatures", "/signatures", Signature],
  ["Settings", "/settings", Settings, "owner"],
  ["Inboxes (accounts)", "/accounts", AtSign, "owner"],
  ["Companies & branding", "/companies", Building2, "owner"],
];

const RECENT = "cmdk-recent";
const loadRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? "[]").slice(0, 5);
  } catch {
    return [];
  }
};
const remember = (q: string) => {
  try {
    localStorage.setItem(RECENT, JSON.stringify([q, ...loadRecent().filter((x) => x !== q)].slice(0, 5)));
  } catch {}
};

/** ⌘K / Ctrl+K: one box to jump anywhere and find any mail, contact or task. */
export function CommandPalette({ nav }: { nav: NavData }) {
  const router = useRouter();
  const dlg = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [remote, setRemote] = useState<Remote | null>(null);
  const [loading, setLoading] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);

  const open = () => {
    if (dlg.current?.open) return input.current?.select();
    setRecent(loadRecent());
    setQ("");
    setRemote(null);
    setSel(0);
    dlg.current?.showModal();
    setTimeout(() => input.current?.focus(), 0);
  };
  const close = () => dlg.current?.close();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (dlg.current?.open) close();
        else open();
      }
    };
    const onOpen = () => open();
    window.addEventListener("keydown", onKey);
    window.addEventListener("palette:open", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("palette:open", onOpen);
    };
  });

  // quick results from the server, 180 ms after the last key
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await fetch(`/api/palette?q=${encodeURIComponent(term)}`, { signal: ctl.signal });
        if (r.ok) setRemote(await r.json());
      } catch {
        /* aborted / offline */
      } finally {
        if (!ctl.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  const items = useMemo<Item[]>(() => {
    const term = q.trim();
    const low = term.toLowerCase();
    const has = (s: string) => s.toLowerCase().includes(low);
    const out: Item[] = [];
    if (!term) {
      out.push({ key: "compose", group: "Quick actions", label: "Write a new mail", hint: "C", icon: PenLine, href: "/compose" });
      out.push({ key: "addtask", group: "Quick actions", label: "Add a task", icon: ListTodo, href: "/tasks" });
      for (const r of recent) out.push({ key: `r-${r}`, group: "Recent searches", label: r, icon: Clock3, run: () => setQ(r) });
    }
    const pages = PAGES.filter(([, , , who]) => !who || nav.role === "owner").filter(([l]) => !term || has(l));
    for (const [l, href, icon] of term ? pages : pages.slice(0, 6)) out.push({ key: `p-${href}`, group: "Go to", label: l, icon, href });
    for (const a of nav.accounts.filter((a) => !term || has(a.nickname ?? "") || has(a.email)))
      out.push({ key: `a-${a.id}`, group: "Inboxes", label: a.nickname || a.email, hint: a.unread ? `${a.unread} new` : a.nickname ? a.email : undefined, icon: AtSign, href: `/?view=all&account=${a.id}` });
    if (term) {
      for (const c of nav.companies.filter((c) => has(c.name))) out.push({ key: `c-${c.id}`, group: "Companies", label: c.name, icon: Building2, href: `/?view=all&company=${c.id}` });
      for (const l of nav.labels.filter((l) => has(l.name))) out.push({ key: `l-${l.id}`, group: "Labels", label: l.name, icon: Tags, href: `/?view=all&label=${l.id}` });
      const fresh = remote && term.length >= 2;
      for (const m of fresh ? remote.mails : [])
        out.push({ key: `m-${m.id}`, group: "Mail", label: m.subject || "(no subject)", hint: [m.from, m.where, formatWhen(new Date(m.at))].filter(Boolean).join(" · "), icon: Mail, href: `/m/${m.id}?view=all` });
      for (const c of fresh ? remote.contacts : [])
        out.push({ key: `ct-${c.email}`, group: "Contacts", label: c.name || c.email, hint: [c.name ? c.email : null, c.location].filter(Boolean).join(" · "), icon: User, href: `/contact?email=${encodeURIComponent(c.email)}` });
      for (const t of fresh ? remote.tasks : []) out.push({ key: `t-${t.id}`, group: "Tasks", label: t.title, icon: ListTodo, href: t.messageId ? `/m/${t.messageId}` : "/tasks" });
      out.push({ key: "smart", group: "Search everything", label: `Smart search “${term}”`, hint: "⌘↵", icon: Sparkles, href: `/search?q=${encodeURIComponent(term)}` });
      out.push({ key: "ask", group: "Search everything", label: `Ask AI “${term}”`, icon: Bot, href: `/agent?new=1&q=${encodeURIComponent(term)}` });
    }
    return out;
  }, [q, remote, recent, nav]);

  const go = (it: Item | undefined) => {
    if (!it) return;
    if (it.run) return it.run();
    if (q.trim().length >= 2 && it.key !== "compose") remember(q.trim());
    close();
    router.push(it.href!);
  };

  // keep the highlighted row in view
  useEffect(() => {
    dlg.current?.querySelector(`[data-idx="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  let lastGroup = "";
  return (
    <dialog
      ref={dlg}
      aria-label="Search and jump"
      className="m-auto mt-[12vh] w-[min(640px,calc(100vw-24px))] overflow-hidden rounded-2xl border border-line bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/40 backdrop:backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === dlg.current) close();
      }}
    >
      <div className="flex items-center gap-2 border-b border-line px-4">
        {loading ? <Loader2 className="size-[18px] shrink-0 animate-spin text-faint" /> : <Search className="size-[18px] shrink-0 text-faint" />}
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
            if (e.target.value.trim().length < 2) setRemote(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(items.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              go((e.metaKey || e.ctrlKey) && q.trim() ? items.find((i) => i.key === "smart") : items[sel]);
            }
          }}
          placeholder="Search mail, contacts, tasks… or jump to a page"
          aria-label="Search"
          role="combobox"
          aria-expanded="true"
          aria-controls="cmdk-list"
          aria-activedescendant={items[sel] ? `cmdk-${sel}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className="h-14 min-w-0 flex-1 bg-transparent text-[1rem] outline-none placeholder:text-faint"
        />
        <kbd className="hidden rounded-md border border-line px-1.5 py-0.5 text-[0.6875rem] text-faint sm:block">Esc</kbd>
      </div>
      <ul id="cmdk-list" role="listbox" className="max-h-[min(60vh,480px)] overflow-y-auto p-1.5">
        {items.map((it, i) => {
          const head = it.group !== lastGroup;
          lastGroup = it.group;
          return (
            <li key={it.key} role="presentation">
              {head && <div className="px-2.5 pt-2.5 pb-1 text-[0.6875rem] font-semibold tracking-wider text-faint uppercase">{it.group}</div>}
              <div
                id={`cmdk-${i}`}
                data-idx={i}
                role="option"
                aria-selected={i === sel}
                onMouseMove={() => setSel(i)}
                onClick={() => go(it)}
                className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2.5 py-1.5 ${i === sel ? "bg-accent-soft" : ""}`}
              >
                <it.icon className={`size-4 shrink-0 ${i === sel ? "text-accent" : "text-muted"}`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[0.875rem]">{it.label}</span>
                  {it.hint && it.group !== "Inboxes" && <span className="block truncate text-xs text-faint">{it.hint}</span>}
                </span>
                {it.hint && it.group === "Inboxes" && <span className="shrink-0 text-xs text-faint">{it.hint}</span>}
                {i === sel && <CornerDownLeft className="size-3.5 shrink-0 text-faint" />}
              </div>
            </li>
          );
        })}
        {q.trim().length >= 2 && remote && !remote.mails.length && !remote.contacts.length && !remote.tasks.length && (
          <li className="px-3 py-2 text-[0.8125rem] text-faint">No quick match. Try Smart search, it understands plain words.</li>
        )}
      </ul>
      <div className="hidden items-center gap-4 border-t border-line px-4 py-2 text-[0.6875rem] text-faint sm:flex">
        <span>↑↓ move</span>
        <span>↵ open</span>
        <span>⌘↵ Smart search</span>
        <span className="ml-auto">⌘K anywhere</span>
      </div>
    </dialog>
  );
}
