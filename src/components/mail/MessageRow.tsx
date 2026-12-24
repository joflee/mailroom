import Link from "next/link";
import { AlarmClock, Paperclip, Pin, Sparkles } from "lucide-react";
import { Avatar } from "../Avatar";
import { CATEGORY_CLASS, CATEGORY_LABEL, TODAY_CLASS, URGENT_CLASS, formatFull, formatWhen, inPriority, isFuture, willBeSorted } from "../labels";
import { labelDot } from "../labelColors";
import { RowActions } from "../actions/ThreadActions";
import { LinkPending } from "./LinkPending";
import { SeenStatus } from "./SeenStatus";
import type { Receipt } from "@/lib/receipts";

export type RowLabel = { id: string; name: string; color: string };
export type Row = {
  id: string;
  threadId: string;
  fromName: string | null;
  fromEmail: string | null;
  subject: string | null;
  snippet: string | null;
  receivedAt: Date;
  isRead: boolean;
  hasAttachments: boolean;
  accountEmail: string;
  isPersonal: boolean;
  companyName: string | null;
  category: string | null;
  priority: string | null;
  summary: string | null;
  status: string | null;
  pinned: boolean;
  snoozedUntil: Date | null;
  threadCount: number;
  labels: RowLabel[];
};

const QUIET = ["promotion", "spam", "other"];

/** At most two tags: how soon (Urgent / Today) and what it is (Order, Lead…). Same size, same place. */
function Tags({ r, aiOn }: { r: Row; aiOn: boolean }) {
  const cat = r.category && !QUIET.includes(r.category) ? r.category : null;
  return (
    <>
      {r.priority === "urgent" && <span className={`tag ${URGENT_CLASS}`}>Urgent</span>}
      {r.priority === "today" && <span className={`tag ${TODAY_CLASS}`}>Today</span>}
      {cat && <span className={`tag ${CATEGORY_CLASS[cat]}`}>{CATEGORY_LABEL[cat]}</span>}
      {!r.category && aiOn && willBeSorted(r.receivedAt) && <span className="tag bg-(--cat-quiet-bg) text-(--cat-quiet)">Sorting…</span>}
    </>
  );
}

/** receipt: read status of our last mail in the conversation, when it is the latest one.
 *  split: the row sits in the narrow list column of the split view on wide screens (lg+): stacked layout there. */
export function MessageRow({ r, href, selected, allLabels, aiOn = true, split = false, receipt }: { r: Row; href: string; selected?: boolean; allLabels: RowLabel[]; aiOn?: boolean; split?: boolean; receipt?: Receipt }) {
  const unread = !r.isRead;
  const badge = r.isPersonal ? "Personal" : r.companyName;
  const sender = r.fromName || r.fromEmail || "(unknown)";
  const snoozed = isFuture(r.snoozedUntil);

  return (
    <div className={`group relative rounded-xl transition ${selected ? "bg-selected" : "hover:bg-surface-2 focus-within:bg-surface-2"}`}>
      <Link href={href} aria-current={selected ? "true" : undefined} className="block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {unread && <span className="sr-only">Unread. </span>}
        <LinkPending />

        {/* ---------- wide: one line ---------- */}
        <div className={`hidden h-11 items-center gap-3 pr-3 pl-2.5 md:flex ${split ? "lg:hidden" : ""}`}>
          <span data-unread-dot="" className={`size-1.5 shrink-0 rounded-full ${unread ? "bg-accent" : ""}`} aria-hidden />
          <Avatar name={r.fromName} email={r.fromEmail} size={28} badge={badge} />
          <span className={`w-40 shrink-0 truncate text-[0.875rem] xl:w-48 ${unread ? "font-semibold" : "text-muted"}`}>{sender}</span>
          <span className="flex min-w-0 flex-1 items-center gap-2 text-[0.875rem]">
            <span className={`shrink truncate ${unread ? "font-medium" : "text-muted"}`} style={{ maxWidth: "55%" }}>
              {r.subject || "(no subject)"}
            </span>
            {r.threadCount > 1 && <span className="shrink-0 rounded-md bg-surface-2 px-1.5 text-[0.6875rem] leading-5 font-medium text-muted ring-1 ring-line">{r.threadCount}</span>}
            {receipt && <SeenStatus r={receipt} compact prefix="Your last mail: " />}
            {r.hasAttachments && <Paperclip className="size-3.5 shrink-0 text-faint" aria-label="Has attachment" />}
            {r.labels.map((l) => (
              <span key={l.id} className="size-2 shrink-0 rounded-full" style={{ background: labelDot(l.color) }} title={l.name} aria-label={`Label ${l.name}`} />
            ))}
            <span className="flex min-w-0 items-center gap-1 truncate text-faint">
              {r.summary && <Sparkles className="size-3 shrink-0 text-accent" aria-label="AI summary" />}
              <span className="truncate">{r.summary ?? r.snippet}</span>
            </span>
          </span>
          {/* one tidy column: tags always line up */}
          <span className="hidden w-[11.5rem] shrink-0 items-center justify-end gap-1 overflow-hidden lg:flex">
            <Tags r={r} aiOn={aiOn} />
          </span>
          {r.pinned && <Pin className="size-3.5 shrink-0 text-accent" aria-label="Pinned" />}
          {snoozed && <AlarmClock className="size-3.5 shrink-0 text-priority-fg" aria-label="Snoozed" />}
          <span className={`w-16 shrink-0 text-right text-xs tabular-nums group-hover:invisible group-focus-within:invisible ${unread ? "font-medium text-fg" : "text-faint"}`}>
            {snoozed && r.snoozedUntil ? `Wakes ${formatFull(r.snoozedUntil)}` : formatWhen(r.receivedAt)}
          </span>
        </div>

        {/* ---------- narrow: stacked ---------- */}
        <div className={`flex gap-3 px-3 py-3 md:hidden ${split ? "lg:flex" : ""}`}>
          <span className="absolute top-1/2 left-1 size-1.5 -translate-y-1/2 rounded-full bg-accent" hidden={!unread} aria-hidden />
          <Avatar name={r.fromName} email={r.fromEmail} size={40} badge={badge} />
          <div className={`min-w-0 flex-1 ${unread ? "" : "opacity-75"}`}>
            <div className="flex items-baseline gap-2">
              <span className={`truncate text-[0.9375rem] ${unread ? "font-semibold" : "font-medium"}`}>{sender}</span>
              {r.threadCount > 1 && <span className="text-xs text-faint">{r.threadCount}</span>}
              {receipt && <span className="self-center"><SeenStatus r={receipt} compact prefix="Your last mail: " /></span>}
              {r.pinned && <Pin className="size-3 shrink-0 self-center text-accent" aria-label="Pinned" />}
              {r.hasAttachments && <Paperclip className="size-3.5 shrink-0 self-center text-faint" aria-label="Has attachment" />}
              <span className={`ml-auto shrink-0 text-xs tabular-nums ${unread ? "font-medium text-accent" : "text-faint"}`}>{snoozed && r.snoozedUntil ? `Wakes ${formatFull(r.snoozedUntil)}` : formatWhen(r.receivedAt)}</span>
            </div>
            <div className={`truncate text-sm ${unread ? "font-medium" : "text-muted"}`}>{r.subject || "(no subject)"}</div>
            <div className="mt-0.5 flex items-center gap-1 text-[0.8125rem] text-muted">
              {r.summary && <Sparkles className="size-3 shrink-0 text-accent" aria-label="AI summary" />}
              <span className="truncate">{r.summary ?? r.snippet}</span>
            </div>
            {(r.priority === "urgent" || r.priority === "today" || (r.category && !QUIET.includes(r.category)) || r.labels.length > 0 || (!r.category && aiOn)) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                <Tags r={r} aiOn={aiOn} />
                {r.labels.map((l) => (
                  <span key={l.id} className="tag border border-line text-muted">
                    <span className="size-1.5 rounded-full" style={{ background: labelDot(l.color) }} />
                    {l.name}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </Link>

      {/* hover actions (wide screens) */}
      <div className={`absolute top-1/2 right-2 hidden -translate-y-1/2 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 md:block ${split ? "lg:hidden" : ""}`}>
        <RowActions
          threadId={r.threadId}
          messageHref={href}
          pinned={r.pinned}
          snoozedUntil={r.snoozedUntil ? r.snoozedUntil.toISOString() : null}
          labels={allLabels}
          current={r.labels}
          done={inPriority(r)}
          status={r.status}
        />
      </div>
    </div>
  );
}
