import { PgBoss } from "pg-boss";
import { SORT_WINDOW_DAYS } from "@/components/labels";

export const JOBS = {
  backfill: "backfill-account",
  sync: "sync-account",
  classify: "classify-message",
  pollAll: "poll-all-accounts",
  renewWatches: "renew-watches",
  sendScheduled: "send-scheduled",
  classifyBacklog: "classify-backlog",
  mailAction: "mail-action",
  learnNightly: "learn-nightly",
  morningSummary: "morning-summary",
  eveningReminder: "evening-reminder",
  followUps: "follow-ups",
  contacts: "contacts-refresh",
  contactsAi: "contacts-ai",
  billingExtract: "billing-extract-invoice",
  billingStatement: "billing-parse-statement",
  billingMatch: "billing-match",
  billingScan: "billing-scan-mail",
  mailHarvest: "mail-harvest",
  docIndex: "doc-index",
  invoiceFind: "invoice-find",
} as const;

export type BillingExtractJob = { messageId: string; attachmentId?: string | null; direction?: "received" | "sent" | null; companyId?: string | null; userId?: string | null; auto?: boolean };
export type BillingStatementJob = { statementId: string };
export type MailHarvestJob = { harvestId: string };
export type DocIndexJob = { messageIds?: string[]; limit?: number };
export type InvoiceFindJob = { bankAccountId?: string | null; statementId?: string | null; transactionIds?: string[] | null; userId?: string | null };
export type BillingMatchJob = { companyId?: string | null; invoiceId?: string | null; bankAccountId?: string | null };

export type SyncJob = { accountId: string; reason?: string };
export type ClassifyJob = { messageId: string };
export type MailActionJob = { kind: "read" | "unread" | "archive" | "unarchive" | "trash" | "untrash"; messageIds: string[] };

/**
 * Queue classification for incoming mail that has no AI category yet (newest first). Returns how many were queued.
 * Mail collected by the invoice finder (source = 'harvest') is never AI-sorted.
 */
export async function enqueueUnclassified(limit = 500) {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  const rows = await db.execute<{ id: string }>(sql`
    select m.id from messages m left join classifications c on c.message_id = m.id
    where c.message_id is null and m.is_outgoing = false and m.blocked = false and m.source is distinct from 'harvest' and m.received_at > now() - make_interval(days => ${SORT_WINDOW_DAYS})
    order by m.received_at desc limit ${limit}`);
  const boss = await getBoss();
  for (const r of rows) await boss.send(JOBS.classify, { messageId: r.id }, { singletonKey: `classify-${r.id}`, retryLimit: 3, retryDelay: 60, retryBackoff: true });
  return rows.length;
}

export async function enqueueMailAction(job: MailActionJob, opts: { delaySeconds?: number } = {}) {
  const boss = await getBoss();
  await boss.send(JOBS.mailAction, job, { retryLimit: 3, retryDelay: 30, ...(opts.delaySeconds ? { startAfter: opts.delaySeconds } : {}) });
}

const g = globalThis as unknown as { __boss?: Promise<PgBoss> };

/** Shared pg-boss instance (one per process). The app only sends; the worker also works. */
export function getBoss(): Promise<PgBoss> {
  if (!g.__boss) {
    g.__boss = (async () => {
      const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, schema: "pgboss" });
      boss.on("error", (e) => console.error("[pg-boss]", e));
      await boss.start();
      // "stately" + singletonKey = at most one queued and one running job per account,
      // so a burst of push notifications collapses into one sync.
      await boss.createQueue(JOBS.sync, { policy: "stately" });
      await boss.createQueue(JOBS.backfill, { policy: "stately" });
      await boss.createQueue(JOBS.classify);
      await boss.createQueue(JOBS.pollAll, { policy: "singleton" });
      await boss.createQueue(JOBS.renewWatches, { policy: "singleton" });
      await boss.createQueue(JOBS.sendScheduled, { policy: "singleton" });
      await boss.createQueue(JOBS.classifyBacklog, { policy: "singleton" });
      await boss.createQueue(JOBS.mailAction);
      await boss.createQueue(JOBS.billingExtract);
      // a long PDF statement is many sequential AI calls: the default 15-minute expiry would retry it mid-run
      // (createQueue leaves an existing queue alone, so set it on old installs too)
      await boss.createQueue(JOBS.billingStatement, { expireInSeconds: 3600 });
      await boss.updateQueue(JOBS.billingStatement, { expireInSeconds: 3600 });
      await boss.createQueue(JOBS.billingMatch, { policy: "stately" });
      await boss.createQueue(JOBS.billingScan, { policy: "singleton" });
      await boss.createQueue(JOBS.mailHarvest, { policy: "stately", expireInSeconds: 3600 });
      await boss.createQueue(JOBS.docIndex, { policy: "singleton", expireInSeconds: 3600 });
      await boss.createQueue(JOBS.invoiceFind, { policy: "stately", expireInSeconds: 3600 });
      for (const q of [JOBS.learnNightly, JOBS.morningSummary, JOBS.eveningReminder, JOBS.followUps, JOBS.contacts, JOBS.contactsAi]) await boss.createQueue(q, { policy: "singleton" });
      return boss;
    })();
  }
  return g.__boss;
}

/** Enqueue a sync, collapsing duplicates while one is already waiting. */
export async function enqueueSync(accountId: string, reason: string) {
  const boss = await getBoss();
  await boss.send(JOBS.sync, { accountId, reason } satisfies SyncJob, {
    singletonKey: accountId,
    retryLimit: 3,
    retryDelay: 30,
  });
}
