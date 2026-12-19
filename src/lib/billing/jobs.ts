import type { PgBoss } from "pg-boss";
import { JOBS, type BillingExtractJob, type BillingMatchJob, type BillingStatementJob, type DocIndexJob, type InvoiceFindJob, type MailHarvestJob } from "@/lib/queue";
import { runHarvest } from "@/lib/billing/finder/harvest";
import { indexDocuments } from "@/lib/billing/finder/index";
import { findInvoicesForTransactions } from "@/lib/billing/finder/search";
import { extractInvoiceFromMessage, markScanFailed, scanMailForInvoices } from "@/lib/billing/extract";
import { parseStatement } from "@/lib/billing/statements";
import { runMatching } from "@/lib/billing/match";
import { featureOn } from "@/lib/features";

/** Billing background jobs: invoice extraction from mail, statement parsing, invoice ↔ transaction matching. */
export async function registerBillingJobs(boss: PgBoss) {
  await boss.work<BillingExtractJob, void, { localConcurrency: 2; includeMetadata: true }>(JOBS.billingExtract, { localConcurrency: 2, includeMetadata: true }, async ([job]) => {
    // automatic extraction stops when billing automation is off (a hand-started one still runs)
    if (job.data.auto && !(await featureOn("billing"))) return;
    let r;
    try {
      r = await extractInvoiceFromMessage(job.data);
    } catch (e) {
      // out of retries: record the failure so the 20-minute sweep stops paying for this mail again
      if (job.data.auto && job.retryCount >= job.retryLimit) await markScanFailed(job.data.messageId).catch(() => {});
      throw e;
    }
    if (r.invoiceId) {
      await boss.send(JOBS.billingMatch, { invoiceId: r.invoiceId } satisfies BillingMatchJob, { singletonKey: `inv-${r.invoiceId}`, retryLimit: 2 });
    }
  });
  await boss.work<BillingStatementJob>(JOBS.billingStatement, async ([job]) => {
    console.log("[billing] statement", job.data.statementId, await parseStatement(job.data.statementId));
  });
  await boss.work<BillingMatchJob>(JOBS.billingMatch, async ([job]) => {
    // the nightly full re-match (empty job) is automatic; matches started by an upload or by hand still run
    const d = job.data ?? {};
    if (!d.invoiceId && !d.bankAccountId && !d.companyId && !(await featureOn("billing"))) return;
    console.log("[billing] match", await runMatching(job.data ?? {}));
  });
  // every 20 minutes: sent mail with invoice PDFs (outgoing mail skips classify) + any billing mail the classify hook missed
  await boss.work(JOBS.billingScan, async () => {
    if (!(await featureOn("billing"))) return;
    const r = await scanMailForInvoices({ days: 7, limit: 40 });
    if (r.queued) console.log("[billing] scan queued", r.queued);
    for (const messageId of r.messageIds) {
      await boss.send(JOBS.billingExtract, { messageId, auto: true } satisfies BillingExtractJob, { singletonKey: `bx-${messageId}`, retryLimit: 2, retryDelay: 120 });
    }
  });
  await boss.schedule(JOBS.billingScan, "*/20 * * * *");
  // invoice finder: collect old mail with attachments (incl. Sent), read amounts from PDFs, find the mail behind each bank line
  await boss.work<MailHarvestJob>(JOBS.mailHarvest, async ([job]) => {
    console.log("[finder] harvest", job.data.harvestId, await runHarvest(job.data.harvestId));
  });
  await boss.work<DocIndexJob>(JOBS.docIndex, async ([job]) => {
    if (!(await featureOn("billing"))) return;
    console.log("[finder] index", await indexDocuments(job.data ?? {}));
  });
  await boss.work<InvoiceFindJob>(JOBS.invoiceFind, async ([job]) => {
    console.log("[finder] find", await findInvoicesForTransactions(job.data ?? {}));
  });
  // new mail with attachments gets indexed as it arrives (cheap: PDF text only, no AI)
  await boss.schedule(JOBS.docIndex, "*/15 * * * *", { limit: 200 });
  // nightly safety net: re-run matching for everything (new invoices vs. older transactions and vice versa)
  await boss.schedule(JOBS.billingMatch, "45 2 * * *", {}, { tz: "Asia/Kolkata" });
}
