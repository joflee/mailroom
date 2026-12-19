/** The /billing page state lives in the URL so tabs, filters and the company switcher are linkable. */
export type BillingQuery = {
  tab?: string;
  company?: string;
  /** invoices: received | sent */
  dir?: string;
  /** invoices: review | unpaid | overdue | paid | void */
  status?: string;
  q?: string;
  /** bank: unmatched | suggested | matched | ignored */
  txn?: string;
  /** bank: one account */
  account?: string;
};

export function billingHref(base: BillingQuery, patch: Partial<BillingQuery> = {}) {
  const next = { ...base, ...patch };
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(next)) if (v && !(k === "tab" && v === "overview")) p.set(k, v);
  const s = p.toString();
  return s ? `/billing?${s}` : "/billing";
}
