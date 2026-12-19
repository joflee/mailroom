"use client";

import { Select } from "@/components/ui/Select";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, AtSign, BellOff, ChevronDown, Loader2, RefreshCw, Search, User } from "lucide-react";
import { Avatar } from "../Avatar";
import { EmptyState } from "../EmptyState";
import { avatarColors } from "../labels";
import { updateAccount, syncNow, reorderAccounts } from "@/app/(app)/accounts/actions";
import { useRouter } from "next/navigation";

type Acc = {
  id: string;
  email: string;
  nickname: string | null;
  provider: "gmail" | "imap" | "zoho_mcp";
  imapHost: string | null;
  companyId: string | null;
  alsoCompanyIds: string[];
  status: "ok" | "reconnect_needed" | "error";
  lastError: string | null;
  lastSyncedAt: string | null;
  backfillDoneAt: string | null;
  watchExpiry: string | null;
  notify: "important" | "all" | "off";
  unread: number;
  total: number;
};
type Company = { id: string; name: string; kind: "business" | "personal" };

function ago(iso: string | null) {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

/** Short, plain reason for the row (the full text is inside). */
function friendlyError(e: string) {
  if (/initialization vector|decrypt|unsupported state|auth tag/i.test(e)) return "Saved login can't be read — reconnect this inbox";
  if (/quota|rate limit|429/i.test(e)) return "Google is slowing us down — retrying by itself";
  if (/auth|login|password|credentials|invalid_grant/i.test(e)) return "Login problem — check the password";
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timeout|network/i.test(e)) return "Can't reach the mail server — retrying";
  return e.length > 70 ? `${e.slice(0, 70)}…` : e;
}

function Status({ a }: { a: Acc }) {
  if (a.status !== "ok")
    return (
      <span className="chip bg-danger-soft text-danger">
        <span className="size-1.5 rounded-full bg-danger" /> {a.status === "reconnect_needed" ? "Reconnect" : "Error"}
      </span>
    );
  if (!a.backfillDoneAt)
    return (
      <span className="chip bg-accent-soft text-accent">
        <Loader2 className="size-3 animate-spin" /> Loading
      </span>
    );
  if (a.lastError)
    return (
      <span className="chip bg-warn-bg text-warn-fg">
        <span className="size-1.5 rounded-full bg-current" /> Warning
      </span>
    );
  return (
    <span className="chip bg-ok-soft text-ok">
      <span className="size-1.5 rounded-full bg-ok" /> Live
    </span>
  );
}

function Row({ a, companies, onMove }: { a: Acc; companies: Company[]; onMove: (id: string, dir: -1 | 1) => void }) {
  const providerLabel = a.provider === "gmail" ? "Gmail" : a.provider === "zoho_mcp" ? "Zoho (MCP)" : a.imapHost?.replace(/^(imap|mail)\./, "") ?? "IMAP";
  return (
    <li>
      <details className="group">
        <summary className="grid cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-3 py-2.5 transition hover:bg-surface-2 sm:grid-cols-[auto_minmax(0,1fr)_7rem_6.5rem_5rem_auto] [&::-webkit-details-marker]:hidden">
          <Avatar name={a.nickname} email={a.email} size={34} />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 truncate text-[0.875rem] font-medium">
              <span className="truncate">{a.nickname || a.email}</span>
              {a.notify === "off" && <BellOff className="size-3.5 shrink-0 text-faint" aria-label="Notifications off" />}
            </span>
            {a.status === "reconnect_needed" ? (
              <span className="block truncate text-xs text-danger">Login expired — tap to reconnect</span>
            ) : a.lastError ? (
              <span className="block truncate text-xs text-warn-fg" title={a.lastError}>
                {friendlyError(a.lastError)}
              </span>
            ) : (
              <span className="block truncate text-xs text-muted">{a.nickname ? a.email : providerLabel}</span>
            )}
          </span>
          <span className="hidden truncate text-xs text-muted sm:block">{providerLabel}</span>
          <span className="hidden text-xs text-faint sm:block">{ago(a.lastSyncedAt)}</span>
          <span className="hidden text-right text-xs text-muted tabular-nums sm:block">{a.unread ? `${a.unread} unread` : `${a.total} mails`}</span>
          <span className="flex items-center gap-2">
            <Status a={a} />
            <ChevronDown className="size-4 text-faint transition group-open:rotate-180" />
          </span>
        </summary>

        <div className="space-y-3 border-t border-line bg-surface-2/50 px-3 py-3 sm:pl-[3.75rem]">
          {a.lastError && <p className="rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger">{a.lastError}</p>}
          <p className="text-xs text-muted">
            {a.provider === "imap"
              ? `IMAP · ${a.imapHost ?? ""} · checked every 2 min`
              : a.provider === "zoho_mcp"
                ? "Zoho Mail via MCP · checked every 2 min"
              : a.watchExpiry
                ? `Gmail · instant push until ${new Date(a.watchExpiry).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}`
                : "Gmail · checked every 2 min (instant once the app is live)"}{" "}
            · last sync {ago(a.lastSyncedAt)} · {a.total} mails stored
          </p>
          <form action={updateAccount} className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
            <input type="hidden" name="id" value={a.id} />
            <div>
              <label className="label" htmlFor={`n-${a.id}`}>Inbox name</label>
              <input id={`n-${a.id}`} name="nickname" defaultValue={a.nickname ?? ""} placeholder={a.email} maxLength={40} className="input" />
            </div>
            <div>
              <label className="label" htmlFor={`c-${a.id}`}>Belongs to</label>
              <Select
                id={`c-${a.id}`}
                name="companyId"
                defaultValue={a.companyId ?? ""}
                options={[
                  { value: "", label: "— not set —" },
                  { group: "Personal (hidden from staff)", options: companies.filter((c) => c.kind === "personal").map((c) => ({ value: c.id, label: c.name })) },
                  { group: "Companies", options: companies.filter((c) => c.kind === "business").map((c) => ({ value: c.id, label: c.name })) },
                ]}
              />
            </div>
            <div>
              <label className="label" htmlFor={`p-${a.id}`}>Notifications</label>
              <Select
                id={`p-${a.id}`}
                name="notify"
                defaultValue={a.notify}
                options={[
                  { value: "important", label: "Important only", hint: "urgent, leads, orders" },
                  { value: "all", label: "All new mail" },
                  { value: "off", label: "Off" },
                ]}
              />
            </div>
            <button className="btn">Save</button>
            {companies.some((c) => c.kind === "business" && c.id !== a.companyId) && (
              <fieldset className="sm:col-span-4">
                <legend className="label">Also used for</legend>
                <p className="mb-1.5 text-xs text-muted">Other companies whose mail also comes to this inbox. Billing searches it for their bank lines too.</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {companies
                    .filter((c) => c.kind === "business" && c.id !== a.companyId)
                    .map((c) => (
                      <label key={c.id} className="inline-flex min-h-10 items-center gap-2 text-sm">
                        <input type="checkbox" name="alsoCompanyIds" value={c.id} defaultChecked={a.alsoCompanyIds.includes(c.id)} className="size-4 accent-(--accent)" />
                        {c.name}
                      </label>
                    ))}
                </div>
              </fieldset>
            )}
          </form>
          <div className="flex flex-wrap gap-2">
            <span className="inline-flex items-center rounded-xl border border-line" role="group" aria-label="Order in the sidebar">
              <button type="button" onClick={() => onMove(a.id, -1)} className="inline-flex min-h-10 items-center gap-1 rounded-l-xl px-3 text-[0.8125rem] text-muted hover:bg-surface-2 hover:text-fg" title="Move up in the sidebar">
                <ArrowUp className="size-3.5" /> Up
              </button>
              <button type="button" onClick={() => onMove(a.id, 1)} className="inline-flex min-h-10 items-center gap-1 rounded-r-xl border-l border-line px-3 text-[0.8125rem] text-muted hover:bg-surface-2 hover:text-fg" title="Move down in the sidebar">
                <ArrowDown className="size-3.5" /> Down
              </button>
            </span>
            <form action={syncNow}>
              <input type="hidden" name="id" value={a.id} />
              <button className="btn-ghost text-[0.8125rem]">
                <RefreshCw className="size-3.5" /> Sync now
              </button>
            </form>
            {a.provider === "imap" ? (
              <Link className={`${a.status === "ok" ? "btn-ghost" : "btn"} text-[0.8125rem]`} href={`/accounts/imap?id=${a.id}`}>
                {a.status === "ok" ? "Edit connection" : "Update password"}
              </Link>
            ) : a.provider === "zoho_mcp" ? (
              <>
                <a className={`${a.status === "ok" ? "btn-ghost" : "btn"} text-[0.8125rem]`} href={`/api/zoho/connect?id=${a.id}`}>
                  {a.status === "ok" ? "Sign in to Zoho again" : "Reconnect"}
                </a>
                <Link className="btn-ghost text-[0.8125rem]" href={`/accounts/zoho?id=${a.id}`}>
                  Change server URL
                </Link>
              </>
            ) : (
              <a className={`${a.status === "ok" ? "btn-ghost" : "btn"} text-[0.8125rem]`} href={`/api/google/connect?hint=${encodeURIComponent(a.email)}`}>
                {a.status === "ok" ? "Re-sign in with Google" : "Reconnect"}
              </a>
            )}
          </div>
        </div>
      </details>
    </li>
  );
}

export function AccountsList({ accounts, companies }: { accounts: Acc[]; companies: Company[] }) {
  const router = useRouter();
  // sidebar order = the order accounts arrive in (sort_order); Up / Down swaps with the neighbour
  const move = async (id: string, dir: -1 | 1) => {
    const ids = accounts.map((x) => x.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await reorderAccounts(ids);
    router.refresh();
  };
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "attention">("all");

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = accounts.filter(
      (a) => (filter === "all" || a.status !== "ok" || !!a.lastError) && (!needle || `${a.email} ${a.nickname ?? ""} ${a.imapHost ?? ""}`.toLowerCase().includes(needle)),
    );
    const order = [...companies.filter((c) => c.kind === "personal"), ...companies.filter((c) => c.kind === "business")];
    const out = order.map((c) => ({ key: c.id, title: c.name, personal: c.kind === "personal", items: list.filter((a) => a.companyId === c.id) }));
    out.push({ key: "none", title: "Not assigned", personal: false, items: list.filter((a) => !a.companyId || !companies.some((c) => c.id === a.companyId)) });
    return out.filter((g) => g.items.length);
  }, [accounts, companies, q, filter]);

  const attention = accounts.filter((a) => a.status !== "ok" || a.lastError).length;

  if (!accounts.length)
    return (
      <div className="card">
        <EmptyState icon={AtSign} title="No inbox yet">Use “Add inbox” to connect Gmail, Workspace, Hostinger, Zoho or any IMAP mailbox.</EmptyState>
      </div>
    );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an inbox" aria-label="Find an inbox" className="input pl-9" type="search" />
        </label>
        <div role="tablist" className="flex rounded-[10px] bg-fill p-0.5 text-[0.8125rem]">
          {(
            [
              ["all", `All ${accounts.length}`],
              ["attention", `Needs attention ${attention}`],
            ] as const
          ).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)} className={`h-9 rounded-lg px-3 font-medium ${filter === k ? "bg-surface text-fg shadow-[0_1px_3px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.04)]" : "text-muted hover:text-fg"}`}>
              {l}
            </button>
          ))}
        </div>
      </div>

      {groups.length === 0 && <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">No inbox matches.</p>}

      {groups.map((g) => (
        <section key={g.key} aria-label={g.title}>
          <h2 className="mb-1.5 flex items-center gap-2 px-1 text-[0.8125rem] font-semibold text-muted">
            {g.personal ? <User className="size-3.5" /> : g.key !== "none" ? <span className="size-2 rounded-full" style={{ background: avatarColors(g.title).fg }} /> : null}
            {g.title}
            <span className="text-xs font-normal text-faint">{g.items.length}</span>
          </h2>
          <ul className="card divide-y divide-line overflow-hidden">
            {g.items.map((a) => (
              <Row key={a.id} a={a} companies={companies} onMove={move} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
