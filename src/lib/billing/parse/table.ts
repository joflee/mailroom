import { createHash } from "node:crypto";
import { fromMinor } from "@/lib/billing/money";
import { parseAmount, parseDrCr } from "./amounts";
import { detectDateOrder, parseDate } from "./dates";
import { extractCounterparty } from "./narration";
import type { Cell, ColumnMap, ParsedTxn } from "./types";

const ZERO = BigInt(0);
const abs = (n: bigint) => (n < ZERO ? -n : n);
const text = (c: Cell | undefined): string =>
  c == null ? "" : c instanceof Date ? c.toISOString().slice(0, 10) : String(c).replace(/\s+/g, " ").trim();
const at = (r: Cell[], i: number | undefined): Cell => (i === undefined || i < 0 ? null : r[i] ?? null);

export type ExtractResult = {
  txns: ParsedTxn[];
  notes: string[];
  /** balance printed on an "Opening balance" / "B/F" row, if any */
  opening: bigint | null;
  /** the file's amounts carry no sign of their own (single unsigned Amount column, no Dr/Cr) */
  unsigned: boolean;
  /** signs came from Debit / Credit columns or Dr/Cr markers, so the balance check must not flip them */
  authoritative: boolean;
};

const SKIP_STATUS = /fail|cancel|declin|denied|reject|revers|void|expired/i;
const OPENING = /opening balance|balance b\/?f|brought forward|balance forward|beginning balance|^b\/f$/i;
// footer rows that can carry a date-looking number (HDFC's summary puts the opening balance in the Date column)
const SUMMARY = /statement summary|^(grand |sub ?)?totals?\b|closing balance|^summary\b/i;
const SERIAL = (c: Cell) => typeof c === "number" || (typeof c === "string" && /^\d{5}(\.\d+)?$/.test(c.trim()));
const dayNo = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/**
 * Turns the rows under the header into transactions. Rows without a date are footers, repeated page headers or
 * separators ("********") and are skipped, except a narration that wrapped onto the next row, which is appended.
 */
export function extractRows(
  rows: Cell[][],
  headerIndex: number,
  map: ColumnMap,
  opts: { currency: string; bankName?: string | null; country?: string | null },
): ExtractResult {
  const notes: string[] = [];
  const data = rows.slice(headerIndex + 1);
  const dateCells = data.map((r) => at(r, map.date));
  const order = detectDateOrder(dateCells, opts.currency, opts);
  // a bare number is an Excel date serial only in a column of serials; in a column of real dates it's a total
  const filledDates = dateCells.filter((c) => c != null && c !== "");
  const serialsOk = filledDates.filter(SERIAL).length >= filledDates.length * 0.5;
  let sawExplicit = false;
  const txns: ParsedTxn[] = [];
  let opening: bigint | null = null;
  let otherCurrency = 0;
  let failed = 0;
  let sawSigned = false;
  let last: ParsedTxn | null = null;
  const own = new Set([map.description, map.reference].filter((x): x is number => x !== undefined && x >= 0));

  data.forEach((r, idx) => {
    const rowNo = headerIndex + idx + 2;
    const dateCell = at(r, map.date);
    const date = !serialsOk && SERIAL(dateCell) ? null : parseDate(dateCell, order);
    if (!date) {
      // wrapped narration: only description / reference cells filled, right after a transaction
      const filled = r.map((c, i) => (c != null && text(c) ? i : -1)).filter((i) => i >= 0);
      if (last && filled.length && filled.every((i) => own.has(i))) {
        const more = text(at(r, map.description));
        if (more) last.description = `${last.description} ${more}`.slice(0, 1000);
      } else last = null;
      return;
    }
    last = null;
    const desc = text(at(r, map.description));
    if (SUMMARY.test(desc) || SUMMARY.test(text(dateCell))) return;
    const status = text(at(r, map.status));
    if (status && SKIP_STATUS.test(status)) { failed++; return; }
    const cur = text(at(r, map.currency)).toUpperCase();
    if (cur && /^[A-Z]{3}$/.test(cur) && cur !== opts.currency.toUpperCase()) { otherCurrency++; return; }

    let amount: bigint | null = null;
    if (map.debit !== undefined || map.credit !== undefined) {
      const dr = parseAmount(at(r, map.debit));
      const cr = parseAmount(at(r, map.credit));
      if (dr || cr) {
        // debit columns are money out whatever sign they're printed with; same for credits
        amount = (cr ? abs(cr.minor) : ZERO) - (dr ? abs(dr.minor) : ZERO);
        sawSigned = true;
        sawExplicit = true;
      }
    }
    if (amount === null && map.amount !== undefined) {
      const a = parseAmount(at(r, map.amount));
      if (a) {
        const side = parseDrCr(at(r, map.drcr));
        if (side && !(a.signed && a.minor < ZERO)) amount = side === "dr" ? -abs(a.minor) : abs(a.minor);
        else amount = a.minor;
        if (side || a.signed) sawSigned = true;
        if (side || a.hint) sawExplicit = true;
      }
    }
    const bal = parseAmount(at(r, map.balance));
    const balance = bal ? (bal.hint === "dr" || parseDrCr(at(r, map.balanceDrCr)) === "dr" ? -abs(bal.minor) : bal.minor) : null;
    if (amount === null || amount === ZERO) {
      if (OPENING.test(desc) && balance !== null && !txns.length) opening = balance;
      return; // opening-balance and zero rows carry no money movement
    }
    const reference = text(at(r, map.reference)) || null;
    const party = text(at(r, map.counterparty));
    txns.push({
      txnDate: date,
      valueDate: parseDate(at(r, map.valueDate), order),
      description: (desc || party || reference || "(no description)").slice(0, 1000),
      reference,
      amount,
      balance,
      counterparty: party || null,
      row: rowNo,
    });
    last = txns[txns.length - 1];
  });

  // a date far from all the others is a misread footer / total, not a transaction
  let kept = txns;
  if (txns.length >= 5) {
    const days = txns.map((t) => dayNo(t.txnDate)).sort((a, b) => a - b);
    const median = days[Math.floor(days.length / 2)];
    kept = txns.filter((t) => Math.abs(dayNo(t.txnDate) - median) <= 400);
    const dropped = txns.length - kept.length;
    if (dropped) notes.push(`Skipped ${dropped} row${dropped > 1 ? "s" : ""} dated far outside this statement's period (row ${txns.filter((t) => !kept.includes(t)).slice(0, 5).map((t) => t.row).join(", ")}).`);
  }

  for (const t of kept) if (!t.counterparty) t.counterparty = extractCounterparty(t.description);
  if (otherCurrency) notes.push(`Skipped ${otherCurrency} row${otherCurrency > 1 ? "s" : ""} in other currencies.`);
  if (failed) notes.push(`Skipped ${failed} failed or cancelled row${failed > 1 ? "s" : ""}.`);
  return { txns: kept, notes, opening, unsigned: !sawSigned && kept.every((t) => t.amount > ZERO), authoritative: sawExplicit };
}

export type ReconcileResult = {
  txns: ParsedTxn[];
  /** signs were the wrong way round for this bank and have been flipped */
  flipped: boolean;
  /** signs were read from balance movements (unsigned Amount column) */
  inferred: boolean;
  /** with `unsigned`: how many rows' direction the balance actually confirmed */
  signsKnown: number;
  /** source row numbers whose balance doesn't follow from the previous row */
  mismatchRows: number[];
  notes: string[];
};

/**
 * Uses the running balance (when the statement has one) to check the sign convention: tries both file orders
 * (oldest-first / newest-first) and both signs, keeps the combination most rows agree with, flips every amount if
 * the flipped convention wins, and lists rows that don't reconcile. Unsigned amounts get their sign from the balance.
 * Never flips signs that came from Debit / Credit columns or Dr/Cr markers (`authoritative`). On a card account the
 * balance is what's owed, so it goes up when money goes out (`card`).
 */
export function reconcileBalances(
  input: ParsedTxn[],
  opts: { unsigned?: boolean; opening?: bigint | null; authoritative?: boolean; card?: boolean } = {},
): ReconcileResult {
  const txns = input.map((t) => ({ ...t }));
  const notes: string[] = [];
  const pairs: number[] = [];
  for (let i = 1; i < txns.length; i++) if (txns[i].balance !== null && txns[i - 1].balance !== null) pairs.push(i);
  const res: ReconcileResult = { txns, flipped: false, inferred: false, signsKnown: 0, mismatchRows: [], notes };
  if (pairs.length < 2) return res;
  const one = BigInt(1);
  const norm = opts.card ? -one : one; // balance change = norm × amount

  // delta(i) = how much row i moved the balance, for each file order
  const fwd = (i: number) => txns[i].balance! - txns[i - 1].balance!; // row i's amount, oldest first
  const rev = (i: number) => txns[i - 1].balance! - txns[i].balance!; // row i-1's amount, newest first
  const amtAt = (dir: "fwd" | "rev", i: number) => (dir === "fwd" ? txns[i] : txns[i - 1]);

  if (opts.unsigned) {
    const fit = (dir: "fwd" | "rev") => pairs.filter((i) => abs(dir === "fwd" ? fwd(i) : rev(i)) === abs(amtAt(dir, i).amount)).length;
    const dir = fit("fwd") >= fit("rev") ? "fwd" : "rev";
    let n = 0;
    for (const i of pairs) {
      const d = dir === "fwd" ? fwd(i) : rev(i);
      const t = amtAt(dir, i);
      if (abs(d) !== abs(t.amount)) continue;
      res.signsKnown++;
      if (d * norm < ZERO) { t.amount = -abs(t.amount); n++; }
    }
    // the first row (oldest-first) has no previous row: use the opening balance when printed
    if (dir === "fwd" && opts.opening != null && txns[0].balance !== null) {
      const d0 = (txns[0].balance - opts.opening) * norm;
      if (abs(d0) === abs(txns[0].amount)) {
        res.signsKnown++;
        if (d0 < ZERO) txns[0].amount = -abs(txns[0].amount);
      }
    }
    res.inferred = true;
    if (n) notes.push(`Read money in / out from the balance column for ${n} rows.`);
  }

  const score = (dir: "fwd" | "rev", s: bigint) => pairs.filter((i) => (dir === "fwd" ? fwd(i) : rev(i)) === s * amtAt(dir, i).amount).length;
  const combos = [
    { dir: "fwd" as const, s: norm, n: score("fwd", norm) },
    { dir: "rev" as const, s: norm, n: score("rev", norm) },
    { dir: "fwd" as const, s: -norm, n: score("fwd", -norm) },
    { dir: "rev" as const, s: -norm, n: score("rev", -norm) },
  ].sort((a, b) => b.n - a.n);
  const best = combos[0];
  const normal = combos.find((c) => c.s === norm)!;
  if (!opts.authoritative && best.s === -norm && best.n > normal.n && best.n >= pairs.length * 0.6) {
    for (const t of txns) t.amount = -t.amount;
    res.flipped = true;
    notes.push("Debits and credits were the wrong way round in this file; fixed using the balance column.");
  }
  const chosen = res.flipped ? best : normal;
  const dir = chosen.dir;
  res.mismatchRows = pairs
    .filter((i) => (dir === "fwd" ? fwd(i) : rev(i)) !== norm * amtAt(dir, i).amount)
    .map((i) => (dir === "fwd" ? txns[i].row : txns[i - 1].row));
  if (chosen.n === 0) {
    notes.push("The balance column doesn't follow the amounts, so it wasn't used to check this statement.");
    res.mismatchRows = [];
  } else if (res.mismatchRows.length) {
    const list = res.mismatchRows.slice(0, 10).join(", ");
    notes.push(
      `${res.mismatchRows.length} row${res.mismatchRows.length > 1 ? "s don't" : " doesn't"} add up with the running balance (row ${list}${res.mismatchRows.length > 10 ? ", …" : ""}). They were still imported; check them against the bank.`,
    );
  }
  return res;
}

export const normDesc = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Stable id per statement line: account + date + amount + normalised narration + "n-th time this exact line appears
 * in this file". Two genuine identical rows on the same day stay apart, while re-uploading the same or an overlapping
 * statement produces the same hashes and is skipped.
 */
export function dedupeHashes(bankAccountId: string, txns: ParsedTxn[]): string[] {
  const seen = new Map<string, number>();
  return txns.map((t) => {
    const key = `${t.txnDate}|${fromMinor(t.amount)}|${normDesc(t.description)}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return createHash("sha256").update(`${bankAccountId}|${key}|${n}`).digest("hex");
  });
}
