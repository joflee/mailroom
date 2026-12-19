// Invoice finder: money amounts in free text (PDF text layer, mail body). PURE: no DB, no
// "server-only", so the worker and the self-test (amountstest.ts) can import it.
// The text is untrusted data; it is only scanned with regexes here, never interpreted.
import { toMinor } from "@/lib/billing/money";
import type { Cell } from "@/lib/billing/parse/types";

export type FoundMoney = { minor: bigint; currency: string | null; kind: "total" | "other"; context: string };

const MAX_PER_DOC = 400;
const MAX_MINOR = BigInt("10000000000000"); // 100 billion in major units; anything bigger is an ID, not money
const ZERO = BigInt(0);

// Currency printed right before the number ("$", "US$", "Rs.", "INR ", "₹ ", "€", "USD", "-$"…).
const PREFIX_RE = /(US\$|C\$|A\$|S\$|\$|₹|€|£|\bUSD|\bINR|\bRs\.?|\bEUR|\bGBP|\bAED|\bSGD|\bCAD|\bAUD)\s*(\(|-)?\s*$/i;
// Currency printed right after the number ("101,500.50 USD", "1.234,56 €", "12,000/-").
const SUFFIX_RE = /^\s?(USD|INR|EUR|GBP|AED|SGD|CAD|AUD|€|₹|\$)(?![A-Za-z])/i;

function currencyCode(sym: string, defaultCurrency?: string): string | null {
  const s = sym.toUpperCase().replace(/\.$/, "");
  if (s === "$") return defaultCurrency && ["USD", "CAD", "AUD", "SGD"].includes(defaultCurrency.toUpperCase()) ? defaultCurrency.toUpperCase() : "USD";
  if (s === "US$") return "USD";
  if (s === "C$") return "CAD";
  if (s === "A$") return "AUD";
  if (s === "S$") return "SGD";
  if (s === "₹" || s === "RS" || s === "INR") return "INR";
  if (s === "€" || s === "EUR") return "EUR";
  if (s === "£" || s === "GBP") return "GBP";
  if (/^[A-Z]{3}$/.test(s)) return s;
  return null;
}

/**
 * Parses one numeric token into a plain "1234.56" string, or null when it is not money-shaped.
 * `tagged` = a currency was printed next to it (integers / 1-decimal values are money only then).
 */
function normalizeNumber(tok: string, tagged: boolean, euHint: boolean): string | null {
  // US / Indian grouping with optional decimals: 101,500.50  1,01,500.50  5,000
  const usGroup = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/;
  const inGroup = /^\d{1,2}(,\d{2})*,\d{3}(\.\d{1,2})?$/;
  if (usGroup.test(tok) || inGroup.test(tok)) {
    const [whole, dec] = tok.split(".");
    if (dec === undefined && !tagged) return null;
    if (dec !== undefined && dec.length === 1 && !tagged) return null;
    return whole.replace(/,/g, "") + (dec ? "." + dec : "");
  }
  // plain decimals: 101500.50 (or 5.5 when tagged)
  if (/^\d+\.\d{2}$/.test(tok)) return tok;
  if (/^\d+\.\d$/.test(tok)) return tagged ? tok : null;
  // plain integer: needs a currency
  if (/^\d+$/.test(tok)) return tagged ? tok : null;
  // EU: 1.234,56  101.500,50  1.234 (with €)  234,56 (with €)
  if (/^\d{1,3}(\.\d{3})+,\d{2}$/.test(tok)) return tok.replace(/\./g, "").replace(",", ".");
  if (/^\d+,\d{2}$/.test(tok) && (tagged || euHint)) return tok.replace(",", ".");
  if (/^\d{1,3}(\.\d{3})+$/.test(tok) && tagged && euHint) return tok.replace(/\./g, "");
  return null;
}

// Words that make the amount next to them the document's total.
const TOTAL_RE =
  /(grand\s+total|invoice\s+total|total\s+amount|total\s+due|total\s+payable|amount\s+due|balance\s+due|amount\s+payable|net\s+payable|amount\s+paid|total\s+paid|net\s+amount\s+payable|to\s+pay|amount\s*\((?:usd|inr|eur|gbp|\$|₹|€)\)|total\s*\(\s*incl[^)]{0,30}\)|total)/gi;
// "total" followed by these is a part, not the total ("Total Tax", "Total Amount Before Tax", "Total Qty").
const NOT_TOTAL_AFTER = /^[\s:]*(tax\b|gst|cgst|sgst|igst|vat\b|discount|qty|quantity|items?\b|hours|hrs|units|weight|taxable|before\s+tax|excl|savings|in\s+words)/i;
const MONEY_IN_GAP = /\d[\d,]*\.\d{2}/;

/**
 * `before` = the label text before the amount, `lastOnLine` = no digits after it on its line,
 * `moneyAfter` = another money amount follows on the same line.
 */
function isTotalLabel(before: string, lastOnLine: boolean, moneyAfter = false): boolean {
  // `before` = up to ~70 chars before the amount (whitespace collapsed).
  let last: RegExpExecArray | null = null;
  TOTAL_RE.lastIndex = 0;
  for (let m = TOTAL_RE.exec(before); m; m = TOTAL_RE.exec(before)) last = m;
  if (!last) return false;
  const label = last[0].toLowerCase();
  const start = last.index;
  const end = start + last[0].length;
  const gap = before.slice(end);
  if (gap.length > 40) return false;
  // "Total 10,000.00 1,800.00 11,800.00" (taxable, tax, total columns): only the last figure of the row is the total
  if (!MONEY_IN_GAP.test(gap) && moneyAfter) return false;
  // another amount sits between the label and this one — except a row "Total 10,000.00 1,800.00 11,800.00"
  // (taxable, tax, total columns) where the last figure on the line is the total
  if (MONEY_IN_GAP.test(gap) && !(lastOnLine && /^[\s:]*([-–(]?\s*(US\$|\$|₹|€|£|Rs\.?|USD|INR|EUR)?\s*\d[\d,.]*\)?\s*)+$/i.test(gap))) return false;
  if (/total/.test(label)) {
    if (/sub[\s-]*$/i.test(before.slice(Math.max(0, start - 4), start))) return false; // Subtotal / Sub-total / Sub Total
    if (/^total/.test(label) && NOT_TOTAL_AFTER.test(before.slice(start + 5))) {
      // "Total Amount Before Tax", "Total Tax Amount": only when the label is bare "total" or "total amount" + before tax
      return false;
    }
    if (/total\s+amount$/.test(label) && NOT_TOTAL_AFTER.test(gap)) return false;
  }
  return true;
}

/**
 * A "-" right before position `idx` (spaces allowed between) that is a minus sign, not a separator:
 * "Total:-1,200.00", "Grand Total :- Rs. 12,000/-", "Balance Due - $1,200.00" and "Total - Rs. 5,000" are labels
 * followed by a dash, common on Indian invoices.
 */
function minusBefore(text: string, idx: number, allowSpace: boolean): boolean {
  let j = idx - 1;
  if (allowSpace) while (j >= 0 && (text[j] === " " || text[j] === "\t")) j--;
  if (j < 0 || (text[j] !== "-" && text[j] !== "\u2212")) return false;
  const glued = j === idx - 1; // "-$250.00" (sign) vs "- $250.00" (dash between label and value)
  let k = j - 1;
  if (k < 0) return true;
  if (/[A-Za-z0-9:]/.test(text[k])) return false; // "Total:-", "Rs-"
  if (!glued && (text[k] === " " || text[k] === "\t")) {
    while (k >= 0 && (text[k] === " " || text[k] === "\t")) k--;
    if (k >= 0 && /[A-Za-z0-9:.)]/.test(text[k])) return false; // "Balance Due - $1,200.00", "Total - Rs. 5,000"
  }
  return true;
}

const CURRENCY_WORDS = /US\$|USD|INR|Rs\.?|EUR|GBP|[₹$€£]|\/-/gi;
/** a line holding just one amount (a PDF value column): "11,800.00", "$1,180.00", "Rs. 12,000/-" */
const isAmountOnlyLine = (line: string) => /^\s*[-(]?\s*\d[\d,.]*\s*\)?\s*$/.test(line.replace(CURRENCY_WORDS, " "));
/** a line with words and no money amount (a PDF label column): "Sub Total", "IGST 18%", "Total" */
const isLabelLine = (line: string) => /[A-Za-z]/.test(line) && !MONEY_IN_GAP.test(line);
const MONEY_AFTER = /\d[\d,]*\.\d{2}|(US\$|\$|₹|€|£|\bRs\.?|\bUSD|\bINR|\bEUR|\bGBP)\s*\d/i;

function contextAround(text: string, start: number, end: number): string {
  return text
    .slice(Math.max(0, start - 40), Math.min(text.length, end + 30))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/** Every money amount in `text`, positive minor units, with the currency printed next to it and whether it is labelled as a total. */
export function findMoney(text: string, opts?: { defaultCurrency?: string }): FoundMoney[] {
  if (!text) return [];
  const euHint = /€|\bEUR\b/.test(text) && /\d{1,3}\.\d{3},\d{2}/.test(text);
  type Hit = FoundMoney & { pos: number };
  const hits: Hit[] = [];

  // line layout, for labels printed on the line(s) above (PDF table cells / stacked label + value columns)
  const lineStarts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  const lineAt = (i: number) => text.slice(lineStarts[i], i + 1 < lineStarts.length ? lineStarts[i + 1] - 1 : text.length);
  const amountOnly = new Map<number, boolean>();
  const isAmt = (i: number) => {
    let v = amountOnly.get(i);
    if (v === undefined) amountOnly.set(i, (v = isAmountOnlyLine(lineAt(i))));
    return v;
  };
  let li = 0;
  /** the label of an amount whose own line has no words before it, or null */
  const labelAbove = (line: number): string | null => {
    if (line === 0) return null;
    if (!isAmt(line)) {
      // "11,800.00 (Rupees …)": the line above is its label unless that is itself a value
      return isAmt(line - 1) ? null : lineAt(line - 1);
    }
    // a column of k bare amounts under a column of labels: pair them by position
    let top = line;
    while (top > 0 && isAmt(top - 1) && line - top < 200) top--;
    let bottom = line;
    while (bottom + 1 < lineStarts.length && isAmt(bottom + 1) && bottom - line < 200) bottom++;
    const k = bottom - top + 1;
    let labels = 0;
    while (top - labels - 1 >= 0 && labels < k && isLabelLine(lineAt(top - labels - 1))) labels++;
    if (labels < k) return null; // labels and values don't line up: leave it unlabelled (the Amount-column fallback may still apply)
    return lineAt(top - k + (line - top));
  };
  const NUM = /\d(?:[\d,.]*\d)?/g;
  for (let m = NUM.exec(text); m; m = NUM.exec(text)) {
    const tok = m[0];
    const start = m.index;
    const end = start + tok.length;
    const prev = text[start - 1] ?? "";
    const prev2 = text[start - 2] ?? "";
    const next = text[end] ?? "";
    const next2 = text[end + 1] ?? "";

    const look = text.slice(Math.max(0, start - 8), start);
    const pre = PREFIX_RE.exec(look);
    const after = text.slice(end, end + 6);
    let suf = SUFFIX_RE.exec(after);
    // "Qty 20 $132.64": a symbol/code followed by another number is that number's prefix, not this one's suffix
    if (suf && /^\s*[-(]?\s*\d/.test(text.slice(end + suf[0].length, end + suf[0].length + 4))) suf = null;
    const slashDash = next === "/" && next2 === "-"; // Indian "12,000/-"

    // glued to letters / IDs: INV-2026-0042, 27AAPFZ1234F1ZV, HDFC0001234, #1234
    if (/[A-Za-z0-9_#@]/.test(prev) && !pre) continue;
    if (prev === "-" && /[A-Za-z0-9]/.test(prev2) && !pre) continue;
    if (prev === "+" || ((prev === "/" || prev === "\\" || prev === ":" || prev === ".") && /\d/.test(prev2))) continue; // 12/01/2026 tail, +1 phone, 10:30
    if (/[A-Za-z_]/.test(next) && !suf) continue;
    if (next === "%" || /^\s?%/.test(after)) continue;
    if ((next === "/" || next === "-" || next === ":") && /\d/.test(next2)) continue; // dates, ranges, phone, times
    if (next === "." && /\d/.test(next2)) continue;

    const tagged = !!pre || !!suf || slashDash;
    const norm = normalizeNumber(tok, tagged, euHint || !!(pre && /€|EUR/i.test(pre[1])) || !!(suf && /€|EUR/i.test(suf[1])));
    if (!norm) continue;
    const minor = toMinor(norm);
    if (minor <= ZERO || minor > MAX_MINOR) continue;

    const preAt = pre ? start - look.length + pre.index : -1; // where the currency symbol starts
    const negative =
      (pre && pre[2] === "-" && !slashDash) || // "Rs.-500" (not "Rs.-11,800/-": the dash is a separator)
      (pre && pre[2] === "(" && next === ")") ||
      (pre && minusBefore(text, preAt, true)) ||
      (pre && /\(\s*$/.test(text.slice(Math.max(0, preAt - 3), preAt)) && next === ")") ||
      (prev === "(" && next === ")") ||
      (!pre && prev === "-" && minusBefore(text, start, false)) ||
      (next === ")" && /\(\s*(US\$|\$|₹|€|£|Rs\.?|USD|INR)?\s*$/i.test(text.slice(Math.max(0, start - 8), start)));

    const sym = pre?.[1] ?? suf?.[1] ?? null;
    const currency = sym ? currencyCode(sym, opts?.defaultCurrency) : null;

    while (li + 1 < lineStarts.length && lineStarts[li + 1] <= start) li++;
    const lineStart = lineStarts[li];
    // label on the same line, or above when nothing (no words, no other figures) precedes the number on its line
    const sameLine = text.slice(lineStart, start);
    let before = sameLine;
    if (!/[A-Za-z0-9]/.test(sameLine.replace(CURRENCY_WORDS, ""))) {
      const label = labelAbove(li);
      if (label != null) before = `${label}\n${sameLine}`;
    }
    before = before.slice(-70).replace(/\s+/g, " ");
    const lineEnd = text.indexOf("\n", end);
    const rest = text.slice(end, lineEnd < 0 ? text.length : lineEnd);
    const lastOnLine = !/\d/.test(rest);
    const moneyAfter = MONEY_AFTER.test(rest.replace(/^\s*\/-/, ""));
    const kind: "total" | "other" = !negative && isTotalLabel(before, lastOnLine, moneyAfter) ? "total" : "other";

    hits.push({ minor, currency, kind, context: contextAround(text, start, end), pos: start });
  }

  // "Amount" column, no total label anywhere: the largest amount, printed last-ish, is the total.
  if (hits.length && !hits.some((h) => h.kind === "total") && /\bamount\b/i.test(text) && isInvoiceLike(text)) {
    let max = hits[0];
    for (const h of hits) if (h.minor > max.minor || (h.minor === max.minor && h.pos > max.pos)) max = h;
    const amountAt = text.search(/\bamount\b/i);
    const idx = hits.indexOf(max);
    const nearEnd = idx >= Math.floor((hits.length - 1) * 0.6) || max.pos >= text.length * 0.5;
    const unique = hits.filter((h) => h.minor === max.minor).length <= 3;
    if (amountAt >= 0 && amountAt < max.pos && nearEnd && unique) {
      for (const h of hits) if (h.minor === max.minor) h.kind = "total";
    }
  }

  // dedupe (minor, kind): keep the first, but take a printed currency from a later copy.
  // The cap applies per kind, so a grand total after hundreds of line amounts (long invoice, ledger) is kept.
  const out: FoundMoney[] = [];
  const seen = new Map<string, FoundMoney>();
  const count = { total: 0, other: 0 };
  for (const h of hits) {
    const key = `${h.minor}|${h.kind}`;
    const have = seen.get(key);
    if (have) {
      if (!have.currency && h.currency) have.currency = h.currency;
      continue;
    }
    if (count[h.kind] >= MAX_PER_DOC) continue;
    count[h.kind]++;
    const item: FoundMoney = { minor: h.minor, currency: h.currency, kind: h.kind, context: h.context };
    seen.set(key, item);
    out.push(item);
  }
  return out;
}

/** Looks like an invoice / bill / receipt (not a contract, deck or brochure). */
export function isInvoiceLike(text: string): boolean {
  if (!text) return false;
  const t = text.slice(0, 100_000);
  if (isBankStatement(t)) return false;
  const strong = /\b(tax\s+invoice|invoice|proforma|pro-forma|bill\s+of\s+supply|receipt|credit\s+note|debit\s+note)\b/i.test(t);
  const signals = [
    /\bbill(ed)?\s+to\b/i,
    /\b(amount|balance|total)\s+due\b/i,
    /\bgrand\s+total\b/i,
    /\bsub[\s-]?total\b/i,
    /\binvoice\s*(no\.?|number|#|date)/i,
    /\bdue\s+date\b/i,
    /\b(payment\s+terms|remit(tance)?\s+to|pay\s+to)\b/i,
    /\b(gstin|hsn|sac|cgst|sgst|igst|vat\s+no|tax\s+id)\b/i,
    /\b(qty|quantity|rate|unit\s+price)\b/i,
    /\btotal\b/i,
    /\bamount\s+paid\b/i,
  ].filter((re) => re.test(t)).length;
  return strong ? signals >= 1 : signals >= 3;
}

/**
 * A bank / card statement (or account ledger): opening / closing balance, Dr / Cr or withdrawal / deposit columns,
 * many date-led rows. Every bank amount sits in it, so it must never stand for an invoice.
 */
export function isBankStatement(text: string): boolean {
  if (!text) return false;
  const t = text.slice(0, 100_000);
  let signals = 0;
  if (/\b(statement\s+of\s+account|account\s+statement|bank\s+statement|card\s+statement|statement\s+period|e-?statement)\b/i.test(t)) signals++;
  if (/\bopening\s+balance\b/i.test(t)) signals++;
  if (/\bclosing\s+balance\b/i.test(t)) signals++;
  if (/\bwithdrawals?\b/i.test(t) && /\bdeposits?\b/i.test(t)) signals++;
  if ((t.match(/(^|\s)(Dr|Cr)\.?(?=\s|$)/gm) ?? []).length >= 5) signals++;
  if (/\b(ifsc|micr|account\s+(no|number)|a\/c\s*no)\b/i.test(t) && /\b(balance)\b/i.test(t)) signals++;
  // many rows starting with a date: 01/02/2026, 2026-02-01, 01-Feb-2026, Feb 01
  const dateRows = (t.match(/^\s*(\d{1,2}[/.-](\d{1,2}|[A-Za-z]{3})[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2}\s+\d{1,2}\b)/gm) ?? []).length;
  if (dateRows >= 15) signals++;
  return signals >= 2;
}

/** A bank / card transaction alert mail ("INR 5,000.00 debited from A/c XX1234 … to MERCHANT"): its amount is the payment itself. */
export function isBankAlert(text: string): boolean {
  if (!text) return false;
  const t = text.slice(0, 20_000);
  const moved = /\b(has\s+been|is|was|been)\s+(debited|credited)\b|\b(debited|credited)\s+(from|to|with|by|in|on)\b|\b(debit|credit)\s+alert\b|\btransaction\s+alert\b/i.test(t);
  const account = /\b(a\/c|acct|account|card)\b.{0,30}(x{2,}|\*{2,}|ending|no\.?|number)|\bavl\.?\s*bal|\bavailable\s+balance\b|\bUPI\s+(ref|txn)/i.test(t);
  return moved && account;
}

// ---------- spreadsheets (.xlsx) → text that findMoney reads ----------

/** a header / label naming money */
const MONEY_WORD = /\b(amounts?|totals?|rates?|price|value|due|tax(es)?|gst|subtotal|costs?|spen[dt]|fees?|charges?|payable|paid|balance)\b/i;
/** a money noun strong enough to beat a count marker in the same header ("Total Amount", "Amount (incl. GST)") */
const STRONG_MONEY_WORD = /\b(amounts?|totals?|price|costs?|fees?)\b/i;
/** a header naming a count / ID: its whole numbers stay whole numbers */
const COUNT_WORD = /\b(qty|quantity|units?|hours?|hrs|days?|nos?|no\.|number|count|year|id|s\.?\s*no|sr|sl|reach|impressions|clicks|frequency|percent(age)?)\b|%|#/i;

/** a number with at most 2 decimals (spreadsheet float noise like 2793.7599999999998 ignored) */
const twoDecimals = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 * Math.max(1, Math.abs(v * 100));

/**
 * A sheet's rows as text: one line per row, filled cells joined by two spaces. Numbers in money columns
 * (header or row label names money, or the column holds values with cents) are printed with 2 decimals so
 * findMoney sees them as money; whole numbers elsewhere (quantities, years, IDs) stay whole and are ignored.
 * A label-less row whose amount is the sum of the figures right above it (a footer total) is labelled "Total".
 */
export function sheetText(rows: Cell[][]): string {
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  // per column: holds 2-decimal values (and nothing with more decimals)
  const centsCol: boolean[] = [];
  for (let c = 0; c < width; c++) {
    let cents = false;
    let long = false;
    for (const r of rows) {
      const v = r[c];
      if (typeof v !== "number" || Number.isInteger(v)) continue;
      if (twoDecimals(v)) cents = true;
      else long = true;
    }
    centsCol.push(cents && !long);
  }

  const head: (string | null)[] = new Array(width).fill(null); // nearest text cell above, per column
  const lines: string[] = [];
  for (let ri = 0; ri < rows.length; ri++) {
    const r = rows[ri];
    const parts: string[] = [];
    let label: string | null = null; // the text cell to the left, with no number in between
    let footerTotal = false;
    for (let c = 0; c < r.length; c++) {
      const v = r[c];
      if (v == null) continue;
      if (typeof v === "string") {
        parts.push(v);
        label = v;
        continue;
      }
      if (v instanceof Date) {
        parts.push(isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10));
        label = null;
        continue;
      }
      if (!Number.isFinite(v)) continue;
      const h = head[c];
      // an explicit count marker wins ("GST %", "Tax Year", "Tax ID") unless a strong money noun is also there
      const countCol = !!h && COUNT_WORD.test(h) && !STRONG_MONEY_WORD.test(h);
      const money = !countCol && ((!!h && MONEY_WORD.test(h)) || centsCol[c] || (!!label && MONEY_WORD.test(label)));
      const neg = v < 0 ? "-" : "";
      const a = Math.abs(v);
      if (money) parts.push(neg + a.toFixed(2));
      else if (Number.isInteger(v)) parts.push(String(v));
      else parts.push(neg + String(Number(a.toPrecision(12))));
      label = null;
      if (money && !r.some((x) => typeof x === "string")) {
        // footer: the sum of the unbroken run of numbers right above in this column
        let sum = 0;
        let n = 0;
        for (let k = ri - 1; k >= 0 && typeof rows[k][c] === "number"; k--, n++) sum += rows[k][c] as number;
        if (n >= 2 && Math.abs(sum - v) < 0.005) footerTotal = true;
      }
    }
    for (let c = 0; c < r.length; c++) if (typeof r[c] === "string") head[c] = r[c] as string;
    lines.push((footerTotal ? "Total  " : "") + parts.filter(Boolean).join("  "));
  }
  return lines.join("\n");
}
