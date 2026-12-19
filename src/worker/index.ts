/**
 * Background worker (separate container, same codebase).
 * - sync-account:     incremental Gmail history sync (from push or poll)
 * - backfill-account: last 30 days after connecting
 * - classify-message: AI category / priority / summary
 * - poll-all-accounts (every 5 min): fallback in case push fails
 * - renew-watches (daily): users.watch expires after 7 days
 */
import { eq, ne, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { getBoss, JOBS, enqueueSync, enqueueUnclassified, type ClassifyJob, type MailActionJob, type SyncJob } from "@/lib/queue";
import { applyMailAction } from "@/lib/mail/actions";
import { eveningReminder, morningSummary, proposeNotesFromToday } from "@/lib/agent/learn";
import { aiEnabled } from "@/lib/settings";
import { ReconnectNeededError } from "@/lib/google/gmail";
import { backfillAny, renewWatch, syncAny } from "@/lib/mail/sync";
import { classifyMessage } from "@/lib/ai/classify";
import { resolveTasksFromMail } from "@/lib/ai/taskResolve";
import { pushToUsers, shouldNotify } from "@/lib/push";
import { and, lte } from "drizzle-orm";
import { sendDraft } from "@/lib/google/send";
import { checkFollowUps } from "@/lib/followups";
import { enrichContacts, refreshContacts } from "@/lib/contacts";
import { registerBillingJobs } from "@/lib/billing/jobs";
import { shouldAutoExtract } from "@/lib/billing/extract";
import { featureOn } from "@/lib/features";

const NOTIFY_LABEL: Record<string, string> = { lead: "New lead", order: "Project", urgent: "Urgent" };

/**
 * Push for fresh mail only (not the 30-day backfill). Each inbox chooses: important (urgent, leads,
 * orders), all (every new mail except spam/promotions) or off. Personal-account mail goes to owners only.
 */
async function notifyNewMail(messageId: string, c: { category: string; priority: string; summaryOneLine: string } | null) {
  const [m] = await db
    .select({
      receivedAt: schema.messages.receivedAt,
      fromName: schema.messages.fromName,
      fromEmail: schema.messages.fromEmail,
      subject: schema.messages.subject,
      snippet: schema.messages.snippet,
      isPersonal: schema.accounts.isPersonal,
      notify: schema.accounts.notify,
      hidden: schema.messages.hidden,
      source: schema.messages.source,
      inbox: sql<string>`coalesce(${schema.accounts.nickname}, ${schema.accounts.email})`,
      company: schema.companies.name,
    })
    .from(schema.messages)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .leftJoin(schema.companies, eq(schema.companies.id, schema.accounts.companyId))
    .where(eq(schema.messages.id, messageId));
  // old mail collected by the invoice finder never notifies
  if (!m || m.hidden || m.source === "harvest" || Date.now() - m.receivedAt.getTime() > 60 * 60_000 || !shouldNotify(m.notify, c)) return;
  const kind = !c ? null : c.priority === "urgent" ? NOTIFY_LABEL.urgent : NOTIFY_LABEL[c.category];
  const where = m.isPersonal ? "Personal" : (m.company ?? m.inbox);
  const from = m.fromName || m.fromEmail;
  await pushToUsers(
    {
      title: kind ? `${kind} · ${where}` : `${from} · ${where}`,
      body: kind ? `${from}: ${c!.summaryOneLine}` : c?.summaryOneLine || m.subject || m.snippet || "New mail",
      url: `/m/${messageId}`,
      tag: messageId,
    },
    { ownersOnly: m.isPersonal },
  );
}

async function main() {
  const boss = await getBoss();

  const onNew = async (messageId: string) => {
    await boss.send(JOBS.classify, { messageId } satisfies ClassifyJob, { retryLimit: 3, retryDelay: 60, retryBackoff: true });
  };

  const recordError = async (accountId: string, err: unknown) => {
    if (err instanceof ReconnectNeededError) return; // already marked
    await db
      .update(schema.accounts)
      .set({ lastError: String((err as Error)?.message ?? err).slice(0, 500) })
      .where(eq(schema.accounts.id, accountId));
  };

  await boss.work<SyncJob>(JOBS.sync, { localConcurrency: 3 }, async ([job]) => {
    try {
      const r = await syncAny(job.data.accountId, onNew);
      console.log(`[sync] ${job.data.accountId} (${job.data.reason ?? "?"})`, r);
    } catch (err) {
      await recordError(job.data.accountId, err);
      if (err instanceof ReconnectNeededError) return;
      throw err;
    }
  });

  await boss.work<SyncJob>(JOBS.backfill, { localConcurrency: 2 }, async ([job]) => {
    try {
      const r = await backfillAny(job.data.accountId, onNew);
      console.log(`[backfill] ${job.data.accountId}`, r);
    } catch (err) {
      await recordError(job.data.accountId, err);
      if (err instanceof ReconnectNeededError) return;
      throw err;
    }
  });

  await boss.work<ClassifyJob>(JOBS.classify, { localConcurrency: 4 }, async ([job]) => {
    const c = await classifyMessage(job.data.messageId); // null when no AI key is saved yet
    await notifyNewMail(job.data.messageId, c);
    // a receipt / "payment confirmed" / "shipped" mail ticks off the matching open task
    if (await featureOn("task_autodone")) await resolveTasksFromMail(job.data.messageId).catch((e) => console.error("[tasks] resolve", (e as Error).message));
    // a bill / invoice mail: read it into Billing (shown under "To review" until the owner confirms). Without an AI
    // classification (no key saved) shouldAutoExtract decides by local signals (invoice-like file / subject / file name).
    if ((await featureOn("billing")) && (await shouldAutoExtract(job.data.messageId, c?.category ?? null).catch(() => false))) {
      await boss.send(JOBS.billingExtract, { messageId: job.data.messageId, auto: true }, { singletonKey: `bx-${job.data.messageId}`, retryLimit: 2, retryDelay: 120 });
    }
  });

  await registerBillingJobs(boss);

  // Every 2 minutes: IMAP accounts always (no push), Gmail only if not synced in the last ~5 minutes (push covers the rest).
  await boss.work(JOBS.pollAll, async () => {
    const accts = await db
      .select({ id: schema.accounts.id, provider: schema.accounts.provider, last: schema.accounts.lastSyncedAt })
      .from(schema.accounts)
      .where(ne(schema.accounts.status, "reconnect_needed"));
    for (const a of accts) {
      if (a.provider === "gmail" && a.last && Date.now() - a.last.getTime() < 4.5 * 60_000) continue;
      await enqueueSync(a.id, "poll");
    }
  });

  await boss.work(JOBS.renewWatches, async () => {
    const accts = await db
      .select({ id: schema.accounts.id })
      .from(schema.accounts)
      .where(ne(schema.accounts.status, "reconnect_needed"));
    for (const a of accts) {
      try {
        console.log("[watch]", a.id, await renewWatch(a.id));
      } catch (err) {
        await recordError(a.id, err);
      }
    }
  });

  // Send Later: every minute, send replies whose time has come (validated when they were scheduled).
  await boss.work(JOBS.sendScheduled, async () => {
    const due = await db
      .select({ id: schema.drafts.id, userId: schema.drafts.createdByUserId, to: schema.drafts.toAddr, cc: schema.drafts.ccAddr, text: schema.drafts.draftText, branded: schema.drafts.branded, bcc: schema.drafts.bccAddr, subject: schema.drafts.subject, html: schema.drafts.bodyHtml, withSignature: schema.drafts.withSignature })
      .from(schema.drafts)
      .where(and(eq(schema.drafts.status, "scheduled"), lte(schema.drafts.scheduledAt, new Date())));
    for (const d of due) {
      try {
        await sendDraft({ draftId: d.id, userId: d.userId ?? "", to: d.to ?? "", cc: d.cc ?? "", text: d.text ?? "", overrideRules: true, fromSchedule: true, branded: d.branded, bcc: d.bcc ?? "", subject: d.subject ?? undefined, html: d.html, withSignature: d.withSignature });
        console.log("[send-later] sent", d.id);
      } catch (err) {
        const msg = String((err as Error)?.message ?? err).slice(0, 300);
        console.error("[send-later] failed", d.id, msg);
        // only a mail that is still waiting goes back to draft (one that went out is already "sent")
        await db.update(schema.drafts).set({ status: "draft", sendError: msg }).where(and(eq(schema.drafts.id, d.id), eq(schema.drafts.status, "scheduled")));
        await pushToUsers({ title: "Scheduled reply not sent", body: msg, url: "/scheduled", tag: `sched-${d.id}` }, { ownersOnly: true }).catch(() => {});
      }
    }
  });

  // Every 10 minutes: sort any incoming mail that has no AI category yet (e.g. mail that arrived before the key was added).
  await boss.work(JOBS.classifyBacklog, async () => {
    if (!(await aiEnabled())) return;
    const n = await enqueueUnclassified(300);
    if (n) console.log(`[classify-backlog] queued ${n}`);
  });

  // Read / unread / archive back to Gmail or the IMAP server.
  await boss.work<MailActionJob>(JOBS.mailAction, { localConcurrency: 2 }, async ([job]) => {
    await applyMailAction(job.data);
  });

  // Phase 4: nightly learning from edits, morning summary, evening pending-reply reminder (India time).
  // each scheduled job checks its Settings → Background features switch first
  await boss.work(JOBS.learnNightly, async () => {
    if (await featureOn("ai_digest")) console.log("[learn] proposed", await proposeNotesFromToday());
  });
  await boss.work(JOBS.morningSummary, async () => {
    if (await featureOn("ai_digest")) await morningSummary();
  });
  await boss.work(JOBS.eveningReminder, async () => {
    if (await featureOn("ai_digest")) await eveningReminder();
  });
  await boss.schedule(JOBS.learnNightly, "0 23 * * *", null, { tz: "Asia/Kolkata" });
  await boss.schedule(JOBS.morningSummary, "30 8 * * *", null, { tz: "Asia/Kolkata" });
  await boss.schedule(JOBS.eveningReminder, "0 19 * * *", null, { tz: "Asia/Kolkata" });

  // Follow-up radar: "remind me if no reply" — nudge the owner when nobody wrote back in time.
  await boss.work(JOBS.followUps, async () => {
    if (!(await featureOn("followups"))) return;
    const due = await checkFollowUps();
    for (const f of due) {
      await pushToUsers({ title: "No reply yet — follow up?", body: `${f.to}: ${f.subject}`.slice(0, 180), url: "/followups", tag: `fu-${f.id}` }, { ownersOnly: true }).catch(() => {});
    }
    if (due.length) console.log(`[follow-ups] ${due.length} due`);
  });
  await boss.schedule(JOBS.followUps, "*/15 * * * *");

  // Contact list: rebuilt from mail every 30 min; AI "what we did" lines at night for people with new mail
  await boss.work(JOBS.contacts, async () => {
    if (await featureOn("contacts")) console.log("[contacts]", await refreshContacts());
  });
  await boss.work(JOBS.contactsAi, async () => {
    if (await featureOn("contacts")) console.log("[contacts] ai", await enrichContacts({ limit: 80 }));
  });
  await boss.schedule(JOBS.contacts, "*/30 * * * *");
  await boss.schedule(JOBS.contactsAi, "30 1 * * *", null, { tz: "Asia/Kolkata" });

  await boss.schedule(JOBS.classifyBacklog, "*/10 * * * *");
  await boss.schedule(JOBS.pollAll, "*/2 * * * *");
  await boss.schedule(JOBS.sendScheduled, "* * * * *");
  await boss.schedule(JOBS.renewWatches, "17 3 * * *"); // daily 03:17

  console.log("[worker] started");

  const shutdown = async () => {
    console.log("[worker] stopping");
    await boss.stop({ graceful: true, timeout: 20_000 });
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error("[worker] fatal", err);
  process.exit(1);
});
