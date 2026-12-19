// Labels, colours and a fetch helper shared by Billing pages (server) and controls (client).

export type InvoiceStatus = "review" | "open" | "partial" | "paid" | "void";
export type Direction = "received" | "sent";

export const STATUS_LABEL: Record<InvoiceStatus | "overdue", string> = {
  review: "To review",
  open: "Unpaid",
  partial: "Part paid",
  paid: "Paid",
  void: "Void",
  overdue: "Overdue",
};

export const STATUS_CLASS: Record<InvoiceStatus | "overdue", string> = {
  review: "bg-warn-bg text-warn-fg",
  open: "bg-accent-soft text-accent",
  partial: "bg-priority-bg text-priority-fg",
  paid: "bg-ok-soft text-ok",
  void: "bg-surface-2 text-muted",
  overdue: "bg-danger-soft text-danger",
};

export const DIRECTION_LABEL: Record<Direction, string> = { received: "Bill received", sent: "Invoice sent" };

export const ENTITY_LABEL: Record<string, string> = {
  llc: "LLC",
  llp: "LLP",
  proprietorship: "Proprietorship",
  pvt_ltd: "Pvt Ltd",
  partnership: "Partnership",
  other: "Other",
};

export const COUNTRY_LABEL: Record<string, string> = { IN: "India", US: "USA", GB: "UK", AE: "UAE", SG: "Singapore", CA: "Canada", AU: "Australia" };

export const CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "SGD", "CAD", "AUD"];

export const IGNORE_REASONS = ["Own account transfer", "Salary", "Tax / GST payment", "Bank charges", "Loan / EMI", "Owner drawings", "Refund", "Other"];

const p2 = (n: number) => String(n).padStart(2, "0");
export const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
};

/** Open / part-paid with a due date in the past. */
export const isOverdue = (i: { status: string; dueDate: string | null }) => (i.status === "open" || i.status === "partial") && !!i.dueDate && i.dueDate < todayYmd();

/** Chip shown for an invoice: overdue wins over unpaid / part paid. */
export const statusKey = (i: { status: string; dueDate: string | null }): InvoiceStatus | "overdue" => (isOverdue(i) ? "overdue" : (i.status as InvoiceStatus));

/** "2026-03-04" → "4 Mar 2026" (dates are calendar days, so no time zone maths). */
export function formatDay(ymd: string | null | undefined, withYear = true) {
  if (!ymd) return "";
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1];
  return withYear ? `${d} ${mon} ${y}` : `${d} ${mon}`;
}

/** JSON / multipart call to a Billing API route; throws the route's error message. */
export async function api<T = Record<string, unknown>>(url: string, opts: { method?: string; json?: unknown; form?: FormData } = {}): Promise<T> {
  const hasJson = opts.json !== undefined;
  const r = await fetch(url, {
    method: opts.method ?? (hasJson || opts.form ? "POST" : "GET"),
    headers: hasJson ? { "content-type": "application/json" } : undefined,
    body: opts.form ?? (hasJson ? JSON.stringify(opts.json) : undefined),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error || "Something went wrong. Try again.");
  return j as T;
}
