import type { BillingCompanySummary } from "@/lib/billing/summary";

/** Totals of the "needs you" counters across the companies in view. */
export function needsYou(summary: BillingCompanySummary[] | null) {
  const out = { review: 0, suggested: 0, unmatched: 0 };
  for (const c of summary ?? []) {
    out.review += c.counts.review;
    out.suggested += c.counts.suggestedMatches;
    out.unmatched += c.counts.unmatchedTxns;
  }
  return out;
}
