import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { BellRing, ChevronLeft, Mail, MessageCircle, PenLine } from "lucide-react";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { visibleAccounts } from "@/lib/access";
import { aiEnabled } from "@/lib/settings";
import { findPhone, whatsappLink } from "@/lib/whatsapp";
import { messagePlainText } from "@/lib/ai/classify";
import { Avatar } from "@/components/Avatar";
import { AiOverview } from "@/components/mail/AiOverview";
import { ContactEditor } from "@/components/contacts/ContactEditor";
import { CATEGORY_CLASS, CATEGORY_LABEL, formatFull, formatWhen } from "@/components/labels";

/** Customer card: everything with one address — conversations, numbers, follow-ups and an AI overview. */
export default async function ContactPage({ searchParams }: PageProps<"/contact">) {
  const user = await requireUser();
  const sp = await searchParams;
  const email = (typeof sp.email === "string" ? sp.email : "").trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email) || email.length > 200) notFound();

  const m = schema.messages;
  const mine = and(visibleAccounts(user), or(sql`lower(${m.fromEmail}) = ${email}`, sql`${m.isOutgoing} and lower(${m.to}) like ${"%" + email.replace(/[\\%_]/g, "\\$&") + "%"}`));

  const [[stats], latestPerThread, cats, [lastIn], followUps, aiOn] = await Promise.all([
    db
      .select({
        total: sql<number>`count(*)::int`,
        fromThem: sql<number>`count(*) filter (where not ${m.isOutgoing})::int`,
        fromUs: sql<number>`count(*) filter (where ${m.isOutgoing})::int`,
        first: sql<Date>`min(${m.receivedAt})`,
        last: sql<Date>`max(${m.receivedAt})`,
        threads: sql<number>`count(distinct ${m.threadId})::int`,
      })
      .from(m)
      .innerJoin(schema.accounts, eq(schema.accounts.id, m.accountId))
      .where(mine),
    db
      .selectDistinctOn([m.threadId], {
        id: m.id,
        threadId: m.threadId,
        subject: m.subject,
        snippet: m.snippet,
        receivedAt: m.receivedAt,
        isOutgoing: m.isOutgoing,
        inbox: sql<string>`coalesce(${schema.accounts.nickname}, ${schema.accounts.email})`,
        count: sql<number>`(select count(*)::int from messages x where x.thread_id = ${m.threadId})`,
      })
      .from(m)
      .innerJoin(schema.accounts, eq(schema.accounts.id, m.accountId))
      .where(mine)
      .orderBy(m.threadId, desc(m.receivedAt)),
    db
      .select({ category: schema.classifications.category, n: sql<number>`count(*)::int` })
      .from(m)
      .innerJoin(schema.accounts, eq(schema.accounts.id, m.accountId))
      .innerJoin(schema.classifications, eq(schema.classifications.messageId, m.id))
      .where(and(mine, eq(m.isOutgoing, false)))
      .groupBy(schema.classifications.category),
    db
      .select({ m })
      .from(m)
      .innerJoin(schema.accounts, eq(schema.accounts.id, m.accountId))
      .where(and(mine, eq(m.isOutgoing, false)))
      .orderBy(desc(m.receivedAt))
      .limit(1),
    db
      .select({ id: schema.drafts.id, subject: schema.drafts.subject, state: schema.drafts.followUpState, at: schema.drafts.followUpAt })
      .from(schema.drafts)
      .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${schema.drafts.accountId}, (select x.account_id from messages x where x.id = ${schema.drafts.messageId}))`)
      .where(and(visibleAccounts(user), eq(schema.drafts.status, "sent"), sql`${schema.drafts.followUpState} in ('waiting','due')`, sql`lower(${schema.drafts.toAddr}) like ${"%" + email.replace(/[\\%_]/g, "\\$&") + "%"}`))
      .limit(10),
    aiEnabled(),
  ]);
  if (!stats || !stats.total) notFound();
  const [contact] = await db.select().from(schema.contacts).where(eq(schema.contacts.email, email));

  const name = contact?.name || lastIn?.m.fromName || email;
  const found = lastIn ? findPhone(messagePlainText(lastIn.m)) : null;
  const phone = contact?.phone?.replace(/\D/g, "") || found;
  const convs = [...latestPerThread].sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
  const fmtDate = (d: Date) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

  return (
    <div className="mx-auto max-w-3xl px-4 pt-[env(safe-area-inset-top,0px)] pb-10 md:px-8 md:pt-6">
      <div className="sticky top-0 z-10 -mx-4 flex items-center gap-1 bg-surface/90 px-2 py-1 backdrop-blur md:static md:mx-0 md:bg-transparent md:px-0">
        <Link href="/contacts" className="icon-btn" aria-label="Back to contacts">
          <ChevronLeft className="size-6" />
        </Link>
        <span className="text-sm font-medium text-muted">Contacts</span>
      </div>

      <header className="mt-2 flex items-center gap-4">
        <Avatar name={lastIn?.m.fromName ?? null} email={email} size={56} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[1.375rem] font-bold tracking-tight">{name}</h1>
          <p className="truncate text-sm text-muted">
            {email}
            {phone && <> · +{phone}</>}
            {contact?.location && <> · {contact.location}</>}
          </p>
        </div>
      </header>

      <div className="mt-4 flex flex-wrap gap-2">
        <Link href={`/compose?to=${encodeURIComponent(email)}`} className="btn">
          <PenLine className="size-4" /> New mail
        </Link>
        {phone && (
          <a href={whatsappLink(phone, lastIn?.m.fromName ?? null, null)} target="_blank" rel="noopener noreferrer" className="btn-ghost border border-line text-ok">
            <MessageCircle className="size-4" /> WhatsApp
          </a>
        )}
        <Link href={`/search?q=${encodeURIComponent(email)}`} className="btn-ghost border border-line">
          <Mail className="size-4" /> Search mail
        </Link>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ["Mails", `${stats.total}`, `${stats.fromThem} from them · ${stats.fromUs} from you`],
          ["Conversations", `${stats.threads}`, ""],
          ["First mail", fmtDate(stats.first), ""],
          ["Last mail", formatWhen(new Date(stats.last)), ""],
        ].map(([k, v, sub]) => (
          <div key={k} className="rounded-2xl border border-line bg-surface px-3 py-2.5">
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="text-[1.0625rem] font-semibold tabular-nums">{v}</dd>
            {sub && <dd className="text-[0.6875rem] text-faint">{sub}</dd>}
          </div>
        ))}
      </dl>

      {cats.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {cats
            .sort((a, b) => b.n - a.n)
            .map((c) => (
              <span key={c.category} className={`chip ${CATEGORY_CLASS[c.category] ?? ""}`}>
                {CATEGORY_LABEL[c.category] ?? c.category} · {c.n}
              </span>
            ))}
        </div>
      )}

      {contact && <ContactEditor c={contact} canEdit={user.role === "owner"} />}

      {aiOn && <AiOverview contact={email} auto={stats.total >= 5} title="About this customer" />}

      {followUps.length > 0 && (
        <section className="mt-6">
          <h2 className="section-title mb-2">Waiting for their reply</h2>
          <ul className="card divide-y divide-line">
            {followUps.map((f) => (
              <li key={f.id} className="flex items-center gap-2 px-3 py-2.5 text-sm">
                <BellRing className={`size-4 shrink-0 ${f.state === "due" ? "text-danger" : "text-faint"}`} />
                <span className="min-w-0 flex-1 truncate">{f.subject || "(no subject)"}</span>
                <span className="shrink-0 text-xs text-faint">{f.state === "due" ? "Follow up now" : f.at ? `Remind ${formatFull(f.at)}` : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-6">
        <h2 className="section-title mb-2">Conversations · {convs.length}</h2>
        <ul className="card divide-y divide-line overflow-hidden">
          {convs.map((t) => (
            <li key={t.threadId}>
              <Link href={`/m/${t.id}`} className="flex flex-col gap-0.5 px-3 py-2.5 transition hover:bg-surface-2">
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-[0.875rem] font-medium">{t.subject || "(no subject)"}</span>
                  <span className="shrink-0 text-xs text-faint tabular-nums">{formatWhen(t.receivedAt)}</span>
                </span>
                <span className="flex items-center gap-2 text-[0.8125rem] text-muted">
                  <span className="min-w-0 flex-1 truncate">
                    {t.isOutgoing ? "You: " : ""}
                    {t.snippet}
                  </span>
                  <span className="shrink-0 text-[0.6875rem] text-faint">
                    {t.inbox} · {t.count} {t.count === 1 ? "mail" : "mails"}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
