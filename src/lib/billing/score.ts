// Pure scoring core for invoice ↔ bank transaction matching (no DB, no AI) so it can be unit-tested.
// All money is bigint minor units; scores are 0..1 combined as independent evidence (noisy-or).
import { absMinor, formatMoney } from "./money";

export type ScoreInvoice = {
  id: string;
  direction: "received" | "sent";
  currency: string;
  invoiceNumber: string | null;
  counterpartyName: string | null;
  counterpartyEmail: string | null;
  issueDate: string | null;
  dueDate: string | null;
  total: bigint;
  subtotal: bigint | null;
  tds: bigint | null;
  /** total − confirmed payments (> 0 for candidates) */
  remaining: bigint;
};

export type ScoreTxn = {
  id: string;
  txnDate: string;
  description: string;
  reference: string | null;
  counterparty: string | null;
  currency: string;
  /** signed: > 0 credit, < 0 debit */
  amount: bigint;
  /** positive, in the txn currency: |amount| − confirmed allocations */
  unallocated: bigint;
};

export type AmountKind = "exact" | "balance" | "rounding" | "tds" | "tds_guess" | "fee" | "partial" | "fx" | "split";

export type PairScore = {
  score: number;
  /** amount of the txn applied to the invoice, invoice currency */
  allocation: bigint;
  kind: AmountKind;
  crossCurrency: boolean;
  refMatch: boolean;
  /** 0..1 counterparty token overlap */
  party: number;
  reason: string;
};

// Evidence strengths (probability-like). Exact amount + invoice no. ≈ 0.88, + a close date → over the 0.9 auto-confirm bar;
// exact amount + full name + date ≈ 0.9; a part payment or a foreign-currency payment never gets there (capped below).
const EV = { exact: 0.6, balance: 0.6, rounding: 0.5, tds: 0.55, tds_guess: 0.45, fee: 0.3, partial: 0.15, fx: 0.1, split: 0.55, ref: 0.7, party: 0.6, date: 0.4 } as const;
const CAP: Partial<Record<AmountKind, number>> = { partial: 0.85, fx: 0.6, split: 0.89 };
export const AUTO_CONFIRM = 0.9;
const TDS_RATES = [BigInt(1), BigInt(2), BigInt(10)];
const ONE_UNIT = BigInt(100);

const STOP = new Set(
  "pvt private ltd limited llp llc inc incorporated corp corporation company co the and of for india indian services service technologies technology tech solutions solution enterprises enterprise industries international global group trading traders exports export imports import payment payments transfer neft rtgs imps upi ach wire bank ref txn chq cheque inward outward credit debit from to by via online fund funds billing invoice inv mr mrs ms dr shri smt"
    .split(" "),
);
const GENERIC_MAIL = new Set("gmail googlemail yahoo outlook hotmail live icloud me rediffmail proton protonmail zoho aol mail yandex gmx".split(" "));

export const fmtAmount = (minor: bigint, currency: string) => formatMoney(minor, currency).replace(/\.00$/, "");

/** "INV-204/24-25" → "INV2042425"; null when too short / too generic to search a narration for. */
export function normInvoiceNo(n: string | null | undefined): string | null {
  const s = (n ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length < 3) return null;
  if (/^\d+$/.test(s) && s.length < 5) return null; // "204" would hit amounts, dates, UTRs
  return s;
}

const compactUpper = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Invoice number appears in the narration/reference, not as part of a longer number. */
export function refInText(invNo: string | null | undefined, ...texts: (string | null | undefined)[]): boolean {
  const n = normInvoiceNo(invNo);
  if (!n) return false;
  const hay = compactUpper(texts.filter(Boolean).join(" "));
  for (let i = hay.indexOf(n); i >= 0; i = hay.indexOf(n, i + 1)) {
    const before = hay[i - 1] ?? "";
    const after = hay[i + n.length] ?? "";
    if (/\d/.test(n[0]) && /\d/.test(before)) continue;
    if (/\d/.test(n[n.length - 1]) && /\d/.test(after)) continue;
    return true;
  }
  return false;
}

/** Distinctive name tokens for a counterparty (+ the company part of a non-webmail address). */
export function partyTokens(name: string | null | undefined, email?: string | null): string[] {
  const out = new Set<string>();
  for (const w of (name ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)) out.add(w);
  }
  const domain = (email ?? "").toLowerCase().split("@")[1];
  if (domain) {
    const labels = domain.split(".").filter((l) => !["com", "co", "in", "net", "org", "io", "us", "uk", "biz", "mail", "billing", "invoice", "email", "notifications"].includes(l));
    const main = labels[labels.length - 1];
    if (main && main.length >= 3 && !GENERIC_MAIL.has(main) && !STOP.has(main)) out.add(main);
  }
  return [...out];
}

/** Share of the invoice's name tokens found in the txn text (narrations are truncated, so prefixes count). */
export function partyOverlap(tokens: string[], ...texts: (string | null | undefined)[]): number {
  if (!tokens.length) return 0;
  const raw = texts.filter(Boolean).join(" ").toLowerCase();
  const words = raw.split(/[^a-z0-9]+/).filter(Boolean);
  const compact = raw.replace(/[^a-z0-9]/g, "");
  let hit = 0;
  for (const t of tokens) {
    if (words.includes(t) || (t.length >= 5 && compact.includes(t)) || words.some((w) => w.length >= 5 && t.startsWith(w))) hit++;
  }
  return hit / tokens.length;
}

export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${a.slice(0, 10)}T00:00:00Z`) - Date.parse(`${b.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}

/** Date closeness 0..1 plus a phrase. Paying between issue and due date, or within a week of due, is normal. */
export function dateScore(inv: Pick<ScoreInvoice, "issueDate" | "dueDate">, txnDate: string): { d: number; text: string } {
  const ref = inv.dueDate ?? inv.issueDate;
  if (!ref) return { d: 0, text: "" };
  const days = dayDiff(txnDate, ref);
  const label = inv.dueDate ? "due date" : "invoice date";
  const text = days === 0 ? `on the ${label}` : `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${days > 0 ? "after" : "before"} ${label}`;
  if (days >= -3 && days <= 7) return { d: 1, text };
  if (inv.issueDate && inv.dueDate && dayDiff(txnDate, inv.issueDate) >= 0 && days <= 0) return { d: 0.9, text };
  if (days < 0) return { d: Math.max(0, 1 - (-days - 3) / 30), text };
  return { d: Math.max(0, 1 - (days - 7) / 53), text };
}

/** Payment must fall in [issue − 5d, (due ?? issue) + 60d]; 180d when the invoice number is in the narration (late payers). */
export function inWindow(inv: Pick<ScoreInvoice, "issueDate" | "dueDate">, txnDate: string, refMatch: boolean): boolean {
  if (inv.issueDate && dayDiff(txnDate, inv.issueDate) < -5) return false;
  const end = inv.dueDate ?? inv.issueDate;
  if (end && dayDiff(txnDate, end) > (refMatch ? 180 : 60)) return false;
  return true;
}

export const directionFits = (dir: ScoreInvoice["direction"], amount: bigint) => (dir === "received" ? amount < BigInt(0) : amount > BigInt(0));

const pct = (base: bigint, rate: bigint) => (base * rate + BigInt(50)) / BigInt(100); // half-up, base ≥ 0

/**
 * How the txn amount relates to the invoice (same currency). null = amounts can't belong together one-to-one.
 * `wholeTxn` = t is the payment's full amount. Settling more than t (TDS, fees, rounding up) is only believable then:
 * the leftover of a payment already split across invoices can't also carry a deduction.
 */
export function amountEvidence(inv: ScoreInvoice, t: bigint, wholeTxn = true): { kind: AmountKind; allocation: bigint; text: string } | null {
  const R = inv.remaining;
  const cur = inv.currency;
  const f = (m: bigint) => fmtAmount(m, cur);
  if (t <= BigInt(0) || R <= BigInt(0)) return null;
  if (t === R) return inv.total === R ? { kind: "exact", allocation: R, text: `Amount ${f(t)} matches exactly` } : { kind: "balance", allocation: R, text: `Amount ${f(t)} matches the balance due` };
  if (absMinor(t - R) <= ONE_UNIT && (wholeTxn || t >= R)) return { kind: "rounding", allocation: R, text: `Amount ${f(t)} matches ${f(R)} within rounding` };
  const unpaid = R === inv.total && wholeTxn;
  // TDS: the payer deducts tax at source and pays the rest; the invoice is still settled in full.
  if (unpaid && inv.tds && inv.tds > BigInt(0) && absMinor(t - (inv.total - inv.tds)) <= ONE_UNIT) {
    return { kind: "tds", allocation: R, text: `Amount ${f(t)} is the total less TDS ${f(inv.tds)}` };
  }
  if (unpaid && !inv.tds && cur.toUpperCase() === "INR") {
    const base = inv.subtotal && inv.subtotal > BigInt(0) ? inv.subtotal : inv.total;
    for (const r of TDS_RATES) {
      const tds = pct(base, r);
      if (absMinor(t - (inv.total - tds)) <= ONE_UNIT) return { kind: "tds_guess", allocation: R, text: `Amount ${f(t)} is the total less ${r}% TDS (${f(tds)})` };
    }
  }
  // Customer paid via Stripe/Razorpay/PayPal: we receive the invoice minus a small fee.
  if (inv.direction === "sent" && t < R && wholeTxn) {
    const cap = BigInt(cur.toUpperCase() === "INR" ? 5000 : 200);
    if (R - t <= R / BigInt(100) || R - t <= cap) return { kind: "fee", allocation: R, text: `Amount ${f(t)} is ${f(R - t)} short of ${f(R)} — likely payment gateway fees` };
  }
  if (t < R) return { kind: "partial", allocation: t, text: `Part payment: ${f(t)} of ${f(R)} due` };
  return null;
}

const noisyOr = (...ev: number[]) => 1 - ev.reduce((p, e) => p * (1 - Math.max(0, Math.min(1, e))), 1);
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Score one invoice against one transaction; null when they can't be a match. */
export function scorePair(inv: ScoreInvoice, txn: ScoreTxn, tokens = partyTokens(inv.counterpartyName, inv.counterpartyEmail)): PairScore | null {
  if (!directionFits(inv.direction, txn.amount) || txn.unallocated <= BigInt(0) || inv.remaining <= BigInt(0)) return null;
  const refMatch = refInText(inv.invoiceNumber, txn.description, txn.reference);
  if (!inWindow(inv, txn.txnDate, refMatch)) return null;
  const party = partyOverlap(tokens, txn.counterparty, txn.description);
  const cross = inv.currency.toUpperCase() !== txn.currency.toUpperCase();

  let amt: { kind: AmountKind; allocation: bigint; text: string } | null;
  if (cross) {
    // FX rate unknown: only a weak hint, and only when the name or invoice no. also points here.
    if (!refMatch && party === 0) return null;
    amt = { kind: "fx", allocation: inv.remaining, text: `Paid in ${txn.currency.toUpperCase()}, invoice in ${inv.currency.toUpperCase()} — check the amount` };
  } else {
    amt = amountEvidence(inv, txn.unallocated, txn.unallocated === absMinor(txn.amount));
    if (!amt) return null;
    // Any small debit is a "part" of a big bill: require the name or invoice no. too.
    if (amt.kind === "partial" && !refMatch && party === 0) return null;
  }

  const date = dateScore(inv, txn.txnDate);
  let score = noisyOr(EV[amt.kind], refMatch ? EV.ref : 0, party * EV.party, date.d * EV.date);
  if (CAP[amt.kind] !== undefined) score = Math.min(score, CAP[amt.kind]!);

  const parts = [amt.text];
  if (refMatch) parts.push(`invoice no. ${inv.invoiceNumber} in narration`);
  if (party > 0) parts.push(`${inv.direction === "received" ? "payee" : "payer"} name ${party >= 1 ? "matches" : "partly matches"} “${inv.counterpartyName ?? tokens.join(" ")}”`);
  if (date.text) parts.push(date.text);
  return { score: round3(score), allocation: amt.allocation, kind: amt.kind, crossCurrency: cross, refMatch, party, reason: parts.join(" · ") };
}

/**
 * Smallest-first subset of 2..max items summing exactly to target (minor units), bounded by maxSteps.
 * `unique` is false when a second, different subset also fits (then it's only a hint).
 */
export function subsetSum(
  target: bigint,
  items: { id: string; amount: bigint }[],
  opts: { min?: number; max?: number; maxSteps?: number } = {},
): { ids: string[]; unique: boolean } | null {
  const min = opts.min ?? 2;
  const max = opts.max ?? 8;
  let steps = opts.maxSteps ?? 50_000;
  const xs = items.filter((i) => i.amount > BigInt(0) && i.amount <= target).sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));
  const suffix: bigint[] = new Array(xs.length + 1).fill(BigInt(0));
  for (let i = xs.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + xs[i].amount;
  const found: string[][] = [];
  const pick: number[] = [];
  const dfs = (start: number, left: bigint): void => {
    if (found.length >= 2 || --steps < 0) return;
    if (left === BigInt(0)) {
      if (pick.length >= min) found.push(pick.map((k) => xs[k].id));
      return;
    }
    if (pick.length >= max || suffix[start] < left) return;
    for (let i = start; i < xs.length; i++) {
      if (xs[i].amount > left) continue;
      pick.push(i);
      dfs(i + 1, left - xs[i].amount);
      pick.pop();
      if (found.length >= 2 || steps < 0) return;
    }
  };
  dfs(0, target);
  if (!found.length) return null;
  return { ids: found[0], unique: found.length === 1 && steps >= 0 };
}

/** Score for one invoice that is part of a multi-invoice payment (txn = sum of several invoices of one counterparty). */
export function scoreSplit(inv: ScoreInvoice, txn: ScoreTxn, count: number, unique: boolean, tokens = partyTokens(inv.counterpartyName, inv.counterpartyEmail)): PairScore {
  const refMatch = refInText(inv.invoiceNumber, txn.description, txn.reference);
  const party = partyOverlap(tokens, txn.counterparty, txn.description);
  const date = dateScore(inv, txn.txnDate);
  let score = noisyOr(EV.split * (unique ? 1 : 0.6), refMatch ? EV.ref : 0, party * EV.party, date.d * EV.date * 0.5);
  score = Math.min(score, CAP.split!);
  const parts = [`One payment of ${fmtAmount(absMinor(txn.amount), txn.currency)} covers ${count} invoices from ${inv.counterpartyName ?? "this party"} (this one ${fmtAmount(inv.remaining, inv.currency)})`];
  if (refMatch) parts.push(`invoice no. ${inv.invoiceNumber} in narration`);
  if (date.text) parts.push(date.text);
  return { score: round3(score), allocation: inv.remaining, kind: "split", crossCurrency: false, refMatch, party, reason: parts.join(" · ") };
}
