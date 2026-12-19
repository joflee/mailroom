// Invoice finder: PURE scoring core (no DB, no AI) — "which mail attachment holds the amount of this bank line?".
// search.ts fetches candidate amounts from doc_amounts with the ranges built here, then ranks them with scoreCandidate.
// All money is bigint minor units. Mail content is untrusted: it is only compared, never interpreted.
import { absMinor } from "../money";
import { dayDiff, fmtAmount, partyOverlap, partyTokens } from "../score";

export type MatchKind = "exact_total" | "exact" | "tds" | "fee" | "wire_fee";
type RangeKind = "exact" | "tds" | "fee" | "wire_fee";

/** One plausible invoice total T for a payment, as an inclusive [min, max] in minor units. */
export type TargetRange = { min: bigint; max: bigint; kind: RangeKind; label: string };

export type FinderCandidate = {
  messageId: string;
  /** the mail's conversation (same invoice forwarded / re-sent in one thread is one document) */
  threadId?: string | null;
  attachmentId: string | null;
  filename: string | null;
  subject: string | null;
  from: string | null;
  to: string | null;
  isOutgoing: boolean;
  receivedAt: string;
  amountMinor: string;
  matchKind: MatchKind;
  context: string | null;
  score: number;
  reasons: string[];
  alreadyInvoiceId: string | null;
};

/** The bank line, as the ranker sees it. */
export type RankTxn = {
  /** signed: > 0 credit (money in), < 0 debit (money out) */
  amount: bigint;
  txnDate: string;
  currency: string;
  /** counterparty name (bank_transactions.counterparty or the narration guess) */
  counterparty: string | null;
  description: string;
};

/** One doc_amounts hit joined with its mail. */
export type RankRow = {
  messageId: string;
  threadId?: string | null;
  attachmentId: string | null;
  filename: string | null;
  subject: string | null;
  fromName: string | null;
  fromEmail: string | null;
  to: string | null;
  cc: string | null;
  replyTo: string | null;
  isOutgoing: boolean;
  receivedAt: Date | string;
  amountMinor: bigint;
  /** currency printed next to the amount, if any */
  docCurrency: string | null;
  docKind: "total" | "other";
  context: string | null;
  /** doc_texts.invoiceLike (null = body amount / not indexed) */
  invoiceLike: boolean | null;
  /** "company" = an inbox of the bank account's company; "personal" = the owner's personal inbox */
  inbox: "company" | "personal";
  alreadyInvoiceId: string | null;
  /** attachment text (or mail body) — only filled for the shortlisted candidates */
  text?: string | null;
};

const B = (n: number) => BigInt(n);
const ZERO = B(0);
const ONE_UNIT = B(100); // TDS is rounded to the rupee / dollar
const TDS_RATES = [1, 2, 10];
const GST = 118; // TDS is often computed on the value before 18% GST

/** a × num / den, half-up (a ≥ 0). */
const mulDiv = (a: bigint, num: number, den: number) => (a * B(num) * B(2) + B(den)) / (B(den) * B(2));

/** Payment gateways / processors that pay out net of their fee. */
const GATEWAY_RE = /\b(razorpay|rzp|stripe|paypal|payu|cashfree|ccavenue|instamojo|phonepe|paytm|billdesk|juspay|easebuzz|pinelabs|square|braintree|adyen|checkout\.com|2checkout|paddle|gumroad|lemon\s*squeezy)\b/i;

/** The bank line names a payment gateway (its narration or counterparty), so the credit may be net of a fee. */
export function isGatewayPayout(txn: { counterparty?: string | null; description?: string | null }): boolean {
  return GATEWAY_RE.test(`${txn.counterparty ?? ""} ${txn.description ?? ""}`);
}

/**
 * Invoice totals that could explain a payment of |amount| (minor):
 * - every line: exactly the amount;
 * - credits (a customer paid our invoice): TDS deducted at 1/2/10 % of T or of T/1.18 (±1 unit), outside India a
 *   bank wire fee (T − A between 5 and 50 units), and a fee: up to 4.5 % + 50 minor when the line names a payment
 *   gateway (`opts.gateway`), else only a rounding band (0.5 % + 50 minor) — a short NEFT is a part payment;
 * - debits (we paid a bill): within 1 % either way (card FX / fees) — weaker evidence.
 * Ordered by how strong the evidence is: classifyAmount returns the first range that holds T.
 */
export function targetRanges(amount: bigint, currency: string, opts: { gateway?: boolean } = {}): TargetRange[] {
  const a = absMinor(amount);
  if (a === ZERO) return [];
  const out: TargetRange[] = [{ min: a, max: a, kind: "exact", label: "the same amount" }];
  if (amount > ZERO) {
    for (const r of TDS_RATES) {
      const onTotal = mulDiv(a, 100, 100 - r); // A = T − r% × T
      out.push({ min: onTotal - ONE_UNIT, max: onTotal + ONE_UNIT, kind: "tds", label: `${r}% TDS deducted` });
      const onBase = mulDiv(a, GST, GST - r); // A = T − r% × T / 1.18
      out.push({ min: onBase - ONE_UNIT, max: onBase + ONE_UNIT, kind: "tds", label: `${r}% TDS on the amount before GST deducted` });
    }
    if (currency.toUpperCase() !== "INR") out.push({ min: a + B(500), max: a + B(5000), kind: "wire_fee", label: "a bank wire fee deducted" });
    if (opts.gateway) out.push({ min: a + B(1), max: mulDiv(a, 1045, 1000) + B(50), kind: "fee", label: "a payment gateway fee deducted" });
    else out.push({ min: a + B(1), max: mulDiv(a, 1005, 1000) + B(50), kind: "fee", label: "a small difference (rounding or bank charges)" });
  } else {
    let d = a / B(100);
    if (d < B(1)) d = B(1);
    out.push({ min: a - d > ZERO ? a - d : B(1), max: a + d, kind: "fee", label: "within 1% (card or FX fee)" });
  }
  return out;
}

/** The ranges merged into as few disjoint [min, max] pairs as possible (for one SQL query). */
export function mergeRanges(ranges: TargetRange[]): { min: bigint; max: bigint }[] {
  const sorted = ranges.map((r) => ({ min: r.min, max: r.max })).sort((x, y) => (x.min < y.min ? -1 : x.min > y.min ? 1 : 0));
  const out: { min: bigint; max: bigint }[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.min <= last.max + B(1)) {
      if (r.max > last.max) last.max = r.max;
    } else out.push({ ...r });
  }
  return out;
}

/** How a document amount T relates to the payment, strongest reading first; null = it can't be this payment. */
export function classifyAmount(
  txn: Pick<RankTxn, "amount" | "currency"> & { counterparty?: string | null; description?: string | null },
  t: bigint,
  docKind: "total" | "other" = "other",
): { kind: MatchKind; label: string } | null {
  const ranges = targetRanges(txn.amount, txn.currency, { gateway: isGatewayPayout(txn) });
  for (const kind of ["exact", "tds", "wire_fee", "fee"] as const) {
    const r = ranges.find((x) => x.kind === kind && t >= x.min && t <= x.max);
    if (r) return { kind: kind === "exact" && docKind === "total" ? "exact_total" : kind, label: r.label };
  }
  return null;
}

// ---------- counterparty ----------

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Distinctive tokens of the bank-side counterparty. */
export function txnPartyTokens(counterparty: string | null): string[] {
  return partyTokens(counterparty);
}

/** The other party of the mail: recipients of what we sent, the sender of what we received. */
export function mailParty(row: Pick<RankRow, "isOutgoing" | "fromName" | "fromEmail" | "to" | "cc" | "replyTo">): { names: string; domains: string[] } {
  const raw = row.isOutgoing ? [row.to, row.cc].filter(Boolean).join(", ") : [row.fromName, row.fromEmail, row.replyTo].filter(Boolean).join(", ");
  const emails = raw.match(EMAIL) ?? [];
  const domains = [...new Set(emails.flatMap((e) => partyTokens(null, e)))];
  const names = raw.replace(EMAIL, " ").replace(/[<>"']/g, " ");
  return { names, domains };
}

/**
 * 0..1: how well the mail's other party matches the bank counterparty. Names count token by token (narrations
 * are truncated, so prefixes count); a company e-mail domain counts as a whole name ("northwindmedia.com" ↔ "NORTHWIND MEDIA SOL").
 */
export function headerPartyScore(tokens: string[], party: { names: string; domains: string[] }): number {
  if (!tokens.length) return 0;
  let best = partyOverlap(tokens, party.names, party.domains.join(" "));
  const joined = tokens.join("");
  for (const d of party.domains) {
    if (d.length < 5) continue;
    // the domain spells the name without spaces: whole name, or its first words
    if (joined.startsWith(d) || compact(d).startsWith(tokens.slice(0, 2).join(""))) best = Math.max(best, 1);
  }
  return best;
}

/** 0..1 overlap of the counterparty tokens with the document text (cheap: normalised includes). */
export function textPartyScore(tokens: string[], text: string | null | undefined): number {
  if (!tokens.length || !text) return 0;
  return partyOverlap(tokens, text.slice(0, 200_000));
}

// ---------- scoring ----------

const INVOICE_WORDS = /\b(invoice|bill|tax invoice|proforma|receipt)\b|\binv[-_ #/]?\d/i;
const AMOUNT_WEIGHT: Record<MatchKind, number> = { exact_total: 0.5, exact: 0.35, tds: 0.3, fee: 0.3, wire_fee: 0.25 };

export type Scored = { score: number; matchKind: MatchKind; reasons: string[]; days: number };

const round3 = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;

/** Score one document amount against the payment. null = the amount doesn't fit at all. */
export function scoreCandidate(txn: RankTxn, row: RankRow, tokens = txnPartyTokens(txn.counterparty)): Scored | null {
  const cls = classifyAmount(txn, row.amountMinor, row.docKind);
  if (!cls) return null;
  const credit = txn.amount > ZERO;
  const reasons: string[] = [];
  const where = row.filename ? `in ${row.filename}` : "in the mail text";
  const amt = fmtAmount(row.amountMinor, txn.currency);

  // amount
  let score = AMOUNT_WEIGHT[cls.kind];
  if (cls.kind === "fee" && !credit) score = 0.2; // debit within 1 %: weaker
  if (cls.kind !== "exact_total" && cls.kind !== "exact" && row.docKind !== "total") score -= 0.1; // a stray line amount near the payment
  if (cls.kind === "exact_total") reasons.push(`Total ${amt} ${where} is the same as the payment`);
  else if (cls.kind === "exact") reasons.push(`${amt} ${where} is the same as the payment`);
  else {
    const diff = row.amountMinor - absMinor(txn.amount);
    const gap = fmtAmount(diff < ZERO ? -diff : diff, txn.currency);
    reasons.push(`${row.docKind === "total" ? "Total " : ""}${amt} ${where}: the payment is ${gap} ${diff >= ZERO ? "less" : "more"} (${cls.label})`);
  }

  // counterparty
  const party = mailParty(row);
  const header = headerPartyScore(tokens, party);
  const inText = textPartyScore(tokens, row.text);
  const p = Math.max(header, inText * 0.8);
  if (p > 0) {
    score += 0.3 * p;
    const who = txn.counterparty ?? "the payer";
    const dir = row.isOutgoing ? "Sent to" : "From";
    if (header >= inText * 0.8) reasons.push(party.domains[0] ? `${dir} ${party.domains[0]}, matching "${who}"` : `${dir} a name matching "${who}"`);
    else reasons.push(`The document mentions "${who}"`);
  }

  // date: invoices are usually mailed weeks before they're paid
  const received = typeof row.receivedAt === "string" ? row.receivedAt : row.receivedAt.toISOString();
  const days = dayDiff(txn.txnDate, received.slice(0, 10)); // > 0: mail came before the payment
  let d = 0;
  if (days >= 0 && days <= 45) d = 0.1;
  else if (days > 45) d = Math.max(0, 0.1 - ((days - 45) / 75) * 0.08);
  else if (days >= -10) d = 0.05;
  score += d;
  reasons.push(days === 0 ? "Mailed the same day as the payment" : days > 0 ? `Mailed ${days} day${days === 1 ? "" : "s"} before the payment` : `Mailed ${-days} day${days === -1 ? "" : "s"} after the payment`);

  // looks like an invoice
  if (row.invoiceLike) {
    score += 0.1;
    reasons.push("The document looks like an invoice");
  } else if (INVOICE_WORDS.test(`${row.filename ?? ""} ${row.subject ?? ""}`)) {
    score += 0.05;
    reasons.push("The subject or file name says invoice");
  }

  // direction: money in ↔ an invoice we sent; money out ↔ a bill we received
  if (credit && !row.isOutgoing) {
    score -= 0.2;
    reasons.push("A mail you received (maybe a remittance advice), not an invoice you sent");
  } else if (!credit && row.isOutgoing) {
    score -= 0.2;
    reasons.push("A mail you sent, not a bill you received");
  }
  if (row.inbox === "personal") {
    score -= 0.05;
    reasons.push("In a personal inbox");
  }
  if (row.docCurrency && row.docCurrency.toUpperCase() !== txn.currency.toUpperCase()) {
    score -= 0.3;
    reasons.push(`The document shows ${row.docCurrency.toUpperCase()}, the payment is in ${txn.currency.toUpperCase()}`);
  }
  if (row.alreadyInvoiceId) reasons.push("Already saved as an invoice");
  return { score: round3(score), matchKind: cls.kind, reasons, days };
}

const docKey = (r: { messageId: string; attachmentId: string | null }) => `${r.messageId}|${r.attachmentId ?? ""}`;

/** Score every row, keep the best amount per document, best first (ties: closer date). */
export function rankCandidates(txn: RankTxn, rows: RankRow[], opts: { limit?: number } = {}): FinderCandidate[] {
  const tokens = txnPartyTokens(txn.counterparty);
  const best = new Map<string, { row: RankRow; s: Scored }>();
  for (const row of rows) {
    const s = scoreCandidate(txn, row, tokens);
    if (!s) continue;
    const k = docKey(row);
    const prev = best.get(k);
    if (!prev || s.score > prev.s.score) best.set(k, { row, s });
  }
  // the mail text's amount and its attached PDF's are one document: keep the PDF
  const withFile = new Set([...best.values()].filter((x) => x.row.attachmentId).map((x) => x.row.messageId));
  for (const [k, x] of best) if (!x.row.attachmentId && withFile.has(x.row.messageId)) best.delete(k);
  const list = [...best.values()].sort((a, b) => b.s.score - a.s.score || Math.abs(a.s.days - 20) - Math.abs(b.s.days - 20));
  return list.slice(0, opts.limit ?? 20).map(({ row, s }) => toCandidate(row, s));
}

function toCandidate(row: RankRow, s: Scored): FinderCandidate {
  return {
    messageId: row.messageId,
    threadId: row.threadId ?? null,
    attachmentId: row.attachmentId,
    filename: row.filename,
    subject: row.subject,
    from: row.fromName && row.fromEmail ? `${row.fromName} <${row.fromEmail}>` : row.fromEmail ?? row.fromName,
    to: row.to,
    isOutgoing: row.isOutgoing,
    receivedAt: typeof row.receivedAt === "string" ? row.receivedAt : row.receivedAt.toISOString(),
    amountMinor: row.amountMinor.toString(),
    matchKind: s.matchKind,
    context: row.context,
    score: s.score,
    reasons: s.reasons,
    alreadyInvoiceId: row.alreadyInvoiceId,
  };
}

export const AUTO_SUGGEST = 0.75;
export const CLEAR_GAP = 0.15;

/**
 * Safe to act on the top candidate without the owner: strong enough, and no different document close behind.
 * Not rivals: the same mail (its text and its PDF), and the same amount in another mail of the same conversation
 * (the invoice forwarded or re-sent). A same-named file in another conversation (last month's "Invoice.pdf",
 * another vendor's) IS a rival, so an exact tie never auto-suggests.
 */
export function clearWinner(cands: FinderCandidate[]): FinderCandidate | null {
  const [top] = cands;
  if (!top || top.score < AUTO_SUGGEST) return null;
  const sameDoc = (c: FinderCandidate) =>
    c.messageId === top.messageId || (!!top.threadId && c.threadId === top.threadId && c.amountMinor === top.amountMinor);
  const rival = cands.slice(1).find((c) => !sameDoc(c));
  if (rival && rival.score >= top.score - CLEAR_GAP) return null;
  return top;
}
