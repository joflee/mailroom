import Link from "next/link";
import { BellRing, PenLine } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { listFollowUps } from "@/lib/followups";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { FollowUpActions } from "@/components/FollowUpActions";
import { formatFull, formatWhen, shortAddress } from "@/components/labels";

/** Follow-up radar: mails you sent with "remind me if no reply". */
export default async function FollowUpsPage() {
  const user = await requireUser();
  const rows = (await listFollowUps(user)).filter((r) => !r.replied);
  const due = rows.filter((r) => r.state === "due");
  const waiting = rows.filter((r) => r.state === "waiting");

  const writeHref = (r: (typeof rows)[number]) =>
    r.openId
      ? `/m/${r.openId}?nudge=1#reply`
      : `/compose?nudge=1&to=${encodeURIComponent(r.to ?? "")}&subject=${encodeURIComponent(/^re:/i.test(r.subject ?? "") ? (r.subject ?? "") : `Re: ${r.subject ?? ""}`)}`;

  const Row = ({ r, isDue }: { r: (typeof rows)[number]; isDue: boolean }) => (
    <li className="space-y-2 px-4 py-3">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-[0.875rem] font-medium" title={r.to ?? ""}>To {shortAddress(r.to)}</span>
        <span className={`shrink-0 text-xs ${isDue ? "font-semibold text-danger" : "text-muted"}`}>
          {isDue ? `Sent ${r.sentAt ? formatWhen(r.sentAt) : ""}, no reply` : `Check ${r.followUpAt ? formatFull(r.followUpAt) : ""}`}
        </span>
      </div>
      <div className="truncate text-[0.8125rem] text-muted">
        {r.openId ? (
          <Link href={`/m/${r.openId}`} className="hover:text-fg hover:underline">
            {r.subject || "(no subject)"}
          </Link>
        ) : (
          r.subject || "(no subject)"
        )}{" "}
        <span className="text-faint">· {r.accountLabel}</span>
      </div>
      {r.text && <div className="line-clamp-2 text-[0.8125rem] text-faint">{r.text}</div>}
      <div className="flex flex-wrap items-center gap-1.5">
        {isDue && (
          <Link href={writeHref(r)} className="btn min-h-9 text-[0.8125rem]">
            <PenLine className="size-4" /> Write follow-up
          </Link>
        )}
        <FollowUpActions id={r.id} />
      </div>
    </li>
  );

  return (
    <div className="mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <PageHeader title="Follow-ups" subtitle="Mails you sent with “remind me if no reply”. When they answer, the reminder goes away by itself." />
      {rows.length === 0 ? (
        <div className="card">
          <EmptyState icon={BellRing} title="No follow-ups waiting">
            When you send a mail, pick “Remind me in 2 days if no reply” next to Send. It shows up here if nobody answers.
          </EmptyState>
        </div>
      ) : (
        <div className="space-y-6">
          {due.length > 0 && (
            <section>
              <h2 className="section-title mb-2 px-1">Follow up now · {due.length}</h2>
              <ul className="card divide-y divide-line overflow-hidden">
                {due.map((r) => (
                  <Row key={r.id} r={r} isDue />
                ))}
              </ul>
            </section>
          )}
          {waiting.length > 0 && (
            <section>
              <h2 className="section-title mb-2 px-1">Waiting for a reply · {waiting.length}</h2>
              <ul className="card divide-y divide-line overflow-hidden">
                {waiting.map((r) => (
                  <Row key={r.id} r={r} isDue={false} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
