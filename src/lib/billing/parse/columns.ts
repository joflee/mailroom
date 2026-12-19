import { parseAmount, parseDrCr } from "./amounts";
import { parseDate } from "./dates";
import type { Cell, ColumnMap } from "./types";

type Field = keyof ColumnMap;

/** Header synonyms per field, most specific first. Matched against a normalised header ("Withdrawal Amt. (INR)" → "withdrawal amt"). */
const SYNONYMS: [Field, RegExp][] = [
  ["valueDate", /^(value date|value dt|val date|value)$/],
  ["date", /^(txn date|tran date|trans date|transaction date|transaction dt|txn dt|tran dt|date|posting date|post date|posted date|booking date|date created|created|created at|created utc|completed date|date utc|transaction posted date)$/],
  ["debit", /^(withdrawal amt|withdrawal amount|withdrawals?|debit|debits|debit amount|debit amt|dr|dr amount|amount debited|money out|paid out|out)$/],
  ["credit", /^(deposit amt|deposit amount|deposits?|credit|credits|credit amount|credit amt|cr|cr amount|amount credited|money in|paid in|in)$/],
  ["drcr", /^(dr cr|cr dr|dr or cr|debit credit|credit debit|d c|c d|dr cr indicator|txn type dr cr)$/],
  ["balance", /^(balance|closing balance|running balance|running bal|available balance|bal|account balance|ledger balance)$/],
  ["amount", /^(amount|transaction amount|txn amount|tran amount|amt|gross|gross amount|value|amount local)$/],
  ["description", /^(narration|description|particulars|remarks|transaction remarks|details|transaction details|transaction description|memo|bank description|transaction particulars|narrative)$/],
  ["reference", /^(chq ref no|chq no|cheque no|cheque number|chq ref number|chqno|ref no|reference|reference no|ref|utr|utr no|ref no cheque no|cheque no ref no|chq ref|transaction id|tran id|check or slip|check number|payment reference|instrument id)$/],
  ["counterparty", /^(payee|name|counterparty|counter party|merchant|beneficiary|beneficiary name|payer|customer name)$/],
  ["currency", /^(currency|ccy|currency code)$/],
  ["status", /^(status|state|transaction status)$/],
];

export function normHeader(c: Cell): string {
  if (typeof c !== "string") return "";
  return c
    .toLowerCase()
    .replace(/\((inr|usd|eur|gbp|rs|₹|\$|in rs|utc|[a-z]{3})\s*\)/g, " ")
    .replace(/\b(inr|usd|in rs)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ #$/, "");
}

export function fieldFor(header: Cell): Field | null {
  const h = normHeader(header);
  if (!h) return null;
  for (const [f, re] of SYNONYMS) if (re.test(h)) return f;
  return null;
}

// Generic names that are often something else (Chase "Details" = DEBIT / CREDIT / CHECK): a real narration column beats them.
const WEAK_DESCRIPTION = /^(details|memo)$/;

/**
 * Map a header row by synonyms. The first column wins per field, except: a specific narration header beats a
 * generic "Details" / "Memo", and Dr/Cr markers go with the column they follow (amount, or balance).
 */
export function mapHeader(header: Cell[]): ColumnMap | null {
  const map: Partial<Record<Field, number>> = {};
  header.forEach((c, i) => {
    const f = fieldFor(c);
    if (!f) return;
    if (map[f] === undefined) map[f] = i;
    else if (f === "description" && WEAK_DESCRIPTION.test(normHeader(header[map.description!])) && !WEAK_DESCRIPTION.test(normHeader(c))) map.description = i;
  });
  // Kotak: "Amount, Dr / Cr, Balance, Dr / Cr" — the marker right after the amount is the amount's, the one right
  // after the balance says whether the balance is overdrawn (OD / cash-credit accounts)
  const markerAfter = (col: number | undefined) => {
    if (col === undefined) return -1;
    const i = col + 1;
    return i < header.length && fieldFor(header[i]) === "drcr" ? i : -1;
  };
  if (map.amount !== undefined) {
    const after = markerAfter(map.amount) !== -1 ? markerAfter(map.amount) : header.findIndex((c, i) => i > map.amount! && i !== markerAfter(map.balance) && fieldFor(c) === "drcr");
    if (after !== -1) map.drcr = after;
    else if (map.drcr !== undefined && map.drcr === markerAfter(map.balance)) delete map.drcr;
  }
  const balMarker = markerAfter(map.balance);
  if (balMarker !== -1 && balMarker !== map.drcr) map.balanceDrCr = balMarker;
  // only a value date: use it as the date
  if (map.date === undefined && map.valueDate !== undefined) { map.date = map.valueDate; delete map.valueDate; }
  // "Details" can be the Dr/Cr marker (Chase: DEBIT / CREDIT) when a real description column exists
  if (map.description === undefined && map.counterparty !== undefined) { map.description = map.counterparty; delete map.counterparty; }
  if (map.date === undefined || map.description === undefined) return null;
  if (map.amount === undefined && map.debit === undefined && map.credit === undefined) return null;
  return map as ColumnMap;
}

const share = (rows: Cell[][], col: number | undefined, ok: (c: Cell) => boolean) => {
  if (col === undefined) return 0;
  const vals = rows.map((r) => r[col]).filter((c) => c != null && c !== "");
  return vals.length ? vals.filter(ok).length / vals.length : 0;
};

export type HeaderGuess = { headerIndex: number; map: ColumnMap; confidence: number };

/**
 * Finds the header row among the first 60 rows (Indian exports have 10–20 lines of account details first)
 * and scores how well the data below it fits the mapping. confidence ≥ 0.7 = trust it, else ask the AI.
 */
export function detectHeader(rows: Cell[][]): HeaderGuess | null {
  let best: HeaderGuess | null = null;
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    const map = mapHeader(rows[i]);
    if (!map) continue;
    const confidence = scoreMapping(rows.slice(i + 1, i + 41), map);
    if (!best || confidence > best.confidence) best = { headerIndex: i, map, confidence };
    if (confidence >= 0.9) break;
  }
  if (best) best.map = refineDrCr(rows.slice(best.headerIndex + 1), rows[best.headerIndex], best.map);
  return best;
}

/** Share of data rows whose date / amount cells actually parse, 0..1. */
export function scoreMapping(sample: Cell[][], map: ColumnMap): number {
  const data = sample.filter((r) => r.filter((c) => c != null).length >= 2);
  if (!data.length) return 0;
  const dated = data.filter((r) => parseDate(r[map.date], "dmy") != null);
  if (!dated.length) return 0;
  const amountOk = (r: Cell[]) =>
    [map.amount, map.debit, map.credit].some((c) => c !== undefined && parseAmount(r[c]) != null);
  const dateShare = dated.length / data.length;
  const amtShare = dated.filter(amountOk).length / dated.length;
  const descShare = share(dated, map.description, (c) => typeof c === "string" && /[a-z]/i.test(c));
  return Math.min(1, 0.15 + dateShare * 0.35 + amtShare * 0.35 + descShare * 0.15);
}

/**
 * Chase's "Details" column holds DEBIT / CREDIT (plus CHECK, DSLIP…); ICICI's "Cr/Dr" may not be detected by name.
 * If no Dr/Cr column was found but a text column's values are (nearly) all Dr/Cr markers, use it; rows with
 * another value there keep the amount's own sign.
 */
function refineDrCr(data: Cell[][], header: Cell[], map: ColumnMap): ColumnMap {
  if (map.amount === undefined || map.drcr !== undefined) return map;
  const sample = data.slice(0, 60);
  // An Amount column that already prints minus signs (Mercury, Chase activity, Wise, Stripe) says the direction itself:
  // a guessed marker column must never override it (Mercury's Status "Sent" once turned every deposit into a debit).
  const amounts = sample.map((r) => parseAmount(r[map.amount!])).filter((a) => a != null);
  if (amounts.length && amounts.filter((a) => a.minor < BigInt(0)).length >= Math.max(1, amounts.length * 0.05)) return map;
  // columns that are known to be something else are never the marker
  const skip = new Set([map.amount, map.date, map.valueDate, map.balance, map.balanceDrCr, map.status, map.reference, map.counterparty, map.currency]);
  for (let i = 0; i < header.length; i++) {
    if (skip.has(i)) continue;
    const vals = sample.map((r) => r[i]).filter((c) => c != null && c !== "");
    const sides = vals.map((c) => parseDrCr(c));
    // a real marker column has both sides (a column that is all "Sent" / all "Debit" is a status, not a direction)
    if (vals.length >= 2 && sides.filter(Boolean).length >= vals.length * 0.9 && sides.includes("dr") && sides.includes("cr")) {
      const next = { ...map, drcr: i };
      if (i === map.description) {
        // the "description" was really the marker; fall back to the next text column
        const alt = header.findIndex((h, j) => j !== i && fieldFor(h) === "description");
        if (alt === -1) return map;
        next.description = alt;
      }
      return next;
    }
  }
  return map;
}
