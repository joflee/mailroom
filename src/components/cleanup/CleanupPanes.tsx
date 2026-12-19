import Link from "next/link";
import { ArrowLeft, Trash2 } from "lucide-react";
import type { SessionUser } from "@/lib/auth/session";
import { topSenders } from "@/lib/cleanup";
import { canBlockDomain, ownDomains } from "@/lib/blocking";
import { listInbox, listLabels } from "@/lib/inbox";
import { aiEnabled } from "@/lib/settings";
import { EmptyState } from "@/components/EmptyState";
import { Avatar } from "@/components/Avatar";
import { MailList } from "@/components/mail/MailList";
import { formatWhen } from "@/components/labels";
import { DeleteAllButton, UnsubscribeButton } from "@/components/actions/SenderTools";

/**
 * Clean up in three panes — senders (or domains) › their mail › the open mail.
 * The open mail is the normal mail page (/m/[id]) with `from=cleanup&by=…&pick=…`, which puts these two panes beside it.
 */
type By = "sender" | "domain";
export type CleanupPick = { by: By; pick: string };

/** Which list the URL asks for. Domains are owner-only. */
export function parseCleanup(user: SessionUser, sp: Record<string, string | string[] | undefined>): CleanupPick {
  const by: By = sp.by === "domain" && user.role === "owner" ? "domain" : "sender";
  const pick = typeof sp.pick === "string" ? sp.pick.trim().toLowerCase().slice(0, 200) : "";
  return { by, pick };
}

export function cleanupHref(by: By, pick?: string) {
  const p = new URLSearchParams();
  if (by === "domain") p.set("by", "domain");
  if (pick) p.set("pick", pick);
  const s = p.toString();
  return `/cleanup${s ? `?${s}` : ""}`;
}

/** Query to add to a mail link so the mail page keeps the Clean up panes beside it. */
export function cleanupMailQuery({ by, pick }: CleanupPick) {
  return { from: "cleanup", by: by === "domain" ? "domain" : undefined, pick };
}

export const mailHref = (c: CleanupPick) => (id: string) => {
  const p = new URLSearchParams({ view: "all", from: "cleanup", pick: c.pick });
  if (c.by === "domain") p.set("by", "domain");
  return `/m/${id}?${p}`;
};

/** Pane 1: who sends the most. */
export async function SendersPane({ user, by, pick }: CleanupPick & { user: SessionUser }) {
  const rows = await topSenders(user, by, 150);
  const total = rows.reduce((n, r) => n + r.mails, 0);
  return (
    <>
      <div className="px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-3 md:pt-5">
        <h1 className="text-[1.625rem] leading-tight font-bold tracking-tight">Clean up</h1>
        <p className="mt-0.5 text-sm text-muted">Who sends you the most mail.</p>
        <nav aria-label="Group by" className="mt-3 flex gap-1.5">
          {(["sender", ...(user.role === "owner" ? ["domain"] : [])] as By[]).map((k) => (
            <Link
              key={k}
              href={cleanupHref(k)}
              aria-current={by === k ? "page" : undefined}
              className={`flex min-h-8 items-center rounded-full border px-3 text-[0.8125rem] transition ${by === k ? "border-accent bg-accent-soft font-medium text-accent" : "border-line text-muted hover:bg-surface-2 hover:text-fg"}`}
            >
              {k === "sender" ? "By sender" : "By domain"}
            </Link>
          ))}
        </nav>
        <p className="mt-2 text-xs text-muted">
          Top {rows.length} {by === "sender" ? "senders" : "domains"} · {total} mails
        </p>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={Trash2} title="Nothing to clean up">Your mailbox has no mail from other senders yet.</EmptyState>
      ) : (
        <ul className="space-y-px px-2 pb-24 md:pb-6">
          {rows.map((r) => {
            const sel = r.key === pick;
            return (
              <li key={r.key}>
                <Link
                  href={cleanupHref(by, r.key)}
                  aria-current={sel ? "true" : undefined}
                  className={`flex min-h-14 items-center gap-3 rounded-xl px-2.5 py-2 transition ${sel ? "bg-accent-soft" : "hover:bg-surface-2"}`}
                >
                  <Avatar name={r.name || r.key} email={by === "sender" ? r.key : null} size={32} />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-sm ${r.unread ? "font-semibold" : "font-medium"} ${sel ? "text-accent" : ""}`}>{by === "sender" ? r.name || r.key : `@${r.key}`}</span>
                    <span className="block truncate text-xs text-muted">
                      {by === "sender" && r.name ? `${r.key} · ` : ""}last {formatWhen(r.last)}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-sm font-semibold tabular-nums">{r.mails}</span>
                    {r.unread > 0 && <span className="block text-[0.6875rem] text-accent tabular-nums">{r.unread} unread</span>}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** Pane 2: the picked sender's mail, with Unsubscribe / Delete all. `selectedThreadId`: the mail open in pane 3. */
export async function SenderMailsPane({ user, by, pick, selectedThreadId }: CleanupPick & { user: SessionUser; selectedThreadId?: string }) {
  const [senders, own, mails, labels, aiOn] = await Promise.all([
    topSenders(user, by, 150),
    ownDomains(),
    listInbox(user, { view: "all", sender: { by, key: pick }, limit: 300 }),
    listLabels(),
    aiEnabled(),
  ]);
  const picked = senders.find((r) => r.key === pick);
  const title = by === "sender" ? picked?.name || pick : `@${pick}`;
  return (
    <div className="pb-24 md:pb-8">
      <header className="sticky top-0 z-20 border-b border-line bg-surface/95 px-4 pt-[calc(env(safe-area-inset-top,0px)+10px)] pb-3 backdrop-blur md:pt-4">
        <Link href={cleanupHref(by)} className="mb-2 inline-flex items-center gap-1 text-sm text-muted hover:text-fg md:hidden">
          <ArrowLeft className="size-4" /> All {by === "sender" ? "senders" : "domains"}
        </Link>
        <div className="flex items-center gap-3">
          <Avatar name={title} email={by === "sender" ? pick : null} size={36} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold">{title}</h2>
            <p className="truncate text-xs text-muted">
              {by === "sender" && picked?.name ? `${pick} · ` : ""}
              {picked
                ? `${picked.mails} ${picked.mails === 1 ? "mail" : "mails"} · ${picked.threads} ${picked.threads === 1 ? "conversation" : "conversations"}${picked.unread ? ` · ${picked.unread} unread` : ""}`
                : `${mails.length} ${mails.length === 1 ? "conversation" : "conversations"}`}
            </p>
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {picked?.canUnsub && <UnsubscribeButton messageId={picked.sampleId} sender={by === "sender" ? pick : (picked.name ?? pick)} />}
          {by === "domain" && !canBlockDomain(pick, own) ? (
            <span className="text-xs text-faint">Public mail service: delete per sender</span>
          ) : (
            <DeleteAllButton sender={by === "sender" ? pick : null} domain={by === "domain" ? pick : null} backHref={cleanupHref(by)} />
          )}
        </div>
        <p className="mt-2 text-xs text-faint">Delete moves mail to Trash (Undo for 60 s). Conversations with your reply or other people&apos;s mail are kept.</p>
      </header>
      <div className="px-1 pt-2 md:px-2">
        <MailList rows={mails} view="all" flat split={!!selectedThreadId} selectedThreadId={selectedThreadId} labels={labels} aiOn={aiOn} hrefFor={mailHref({ by, pick })} emptyText="No mail from them left." />
      </div>
    </div>
  );
}
