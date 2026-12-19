// Invoice finder: reads an invoice / receipt / payment proof from its TEXT (pdftotext -layout or OCR) with
// rules only — no AI, no DB, no fs, no "server-only" (the worker and the self-test rulestest.ts import it).
// The text is untrusted data: it is only scanned with regexes here, never interpreted or executed.
//
// Layout model: a line is split into "cells" at runs of 2+ spaces, each with its start column, so the
// two-column headers pdftotext prints ("Business Information:      Bill To:") can be read block by block.
import { findMoney, isBankStatement, isInvoiceLike } from "./amounts";
import { fromMinor, toMinor } from "@/lib/billing/money";

export type RuleCompany = { id: string; names: string[]; taxIds: string[]; country?: string; currency?: string };
export type RuleHints = {
  amountMinor?: bigint;
  currency?: string;
  direction?: "received" | "sent";
  companyId?: string;
  mailDate?: string; // YYYY-MM-DD
  fromName?: string | null;
  fromEmail?: string | null;
  toEmails?: string[];
  subject?: string | null;
  vendor?: {
    counterpartyName?: string | null;
    counterpartyTaxId?: string | null;
    currency?: string | null;
    category?: string | null;
    numberLabel?: string | null;
  } | null;
};
export type RuleField<T> = { value: T; confidence: number; source: string };
export type RuleKind = "invoice" | "tax_invoice" | "proforma" | "quote" | "receipt" | "payment_proof" | "statement" | "unknown";
export type RuleResult = {
  kind: RuleKind;
  isInvoice: boolean;
  companyId: RuleField<string | null>;
  direction: RuleField<"received" | "sent" | null>;
  invoiceNumber: RuleField<string | null>;
  issueDate: RuleField<string | null>;
  dueDate: RuleField<string | null>;
  currency: RuleField<string | null>;
  subtotal: RuleField<string | null>;
  taxTotal: RuleField<string | null>;
  total: RuleField<string | null>;
  taxBreakdown: Record<string, string>;
  tds: string | null;
  counterpartyName: RuleField<string | null>;
  counterpartyTaxId: RuleField<string | null>;
  counterpartyEmail: string | null;
  description: string | null;
  overall: number;
  notes: string[];
};

const MAX_TEXT = 200_000;
const none = <T>(value: T, source = "not found"): RuleField<T> => ({ value, confidence: 0, source });
const field = <T>(value: T, confidence: number, source: string): RuleField<T> => ({
  value,
  confidence: Math.max(0, Math.min(1, Math.round(confidence * 100) / 100)),
  source,
});
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------- layout

type Cell = { text: string; start: number; end: number };
type Doc = { lines: string[]; cells: Cell[][]; text: string };

function cellsOf(line: string): Cell[] {
  const out: Cell[] = [];
  const re = /\S+(?: \S+)*/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

function normalizeText(raw: string): string {
  let t = raw.slice(0, MAX_TEXT).replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/[   ]/g, " ");
  t = t.replace(/：/g, ":").replace(/[‐‑‒–]/g, "-").replace(/\f/g, "\n");
  // OCR reads "₹" as "%" ("%17,700.00"): only in documents that are clearly in rupees
  if (/\b(INR|Rs\.?|Rupees?|IFSC|NEFT|RTGS|IMPS|GSTIN)\b|₹/i.test(t)) t = t.replace(/(^|[\s:(])%\s?(?=\d[\d,]*(?:\.\d{2})?\b)/gm, "$1₹");
  return t;
}

function makeDoc(text: string): Doc {
  const lines = text.split("\n");
  return { lines, cells: lines.map(cellsOf), text };
}

// ---------------------------------------------------------------- dates

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";

function ymd(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
const DAY_MS = 86_400_000;

export type DateOrder = "dmy" | "mdy";
/**
 * preferDmy: the locale's reading of an ambiguous 04/06/2026. docOrder: the order the document itself proves (another
 * of its dates can only be read one way, e.g. 17.05.2026). strongLocale: currency / tax ids make the locale's order
 * certain. mailDate: only rejects a reading dated after the mail; it never swaps a reading dated before it.
 */
export type DateOpts = { preferDmy?: boolean; mailDate?: string; docOrder?: DateOrder | null; strongLocale?: boolean };

const NUM_DATE_RE = /(?<![\d/.-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?![\d/.-]|:\d)/g;

/** The day/month order a document proves with its own numeric dates: a first part > 12 → dmy, a second part > 12 → mdy. */
export function docDateOrder(text: string): DateOrder | null {
  let dmy = 0;
  let mdy = 0;
  const re = new RegExp(NUM_DATE_RE.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[3].length !== 4) continue; // "12-34-56" is as likely a phone or code as a date
    const a = +m[1], b = +m[2], y = +m[3];
    if (a > 12 && b <= 12 && ymd(y, b, a)) dmy++;
    else if (b > 12 && a <= 12 && ymd(y, a, b)) mdy++;
  }
  if (dmy && !mdy) return "dmy";
  if (mdy && !dmy) return "mdy";
  return null;
}

/** The first date in `s` → { iso, index }. Numeric a/b/y dates: unambiguous first; else the document's own order; else the locale's (mail date only vetoes a future reading). */
export function parseDateIn(s: string, opts: DateOpts = {}): { iso: string; index: number; length: number } | null {
  const found: { iso: string; index: number; length: number }[] = [];
  const add = (m: RegExpExecArray, iso: string | null) => {
    if (iso) found.push({ iso, index: m.index, length: m[0].length });
  };
  let m: RegExpExecArray | null;
  const iso = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g;
  while ((m = iso.exec(s))) add(m, ymd(+m[1], +m[2], +m[3]));
  const dmy = new RegExp(`(?<![\\d])(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-./,]*${MON}[\\s\\-./,]*('?\\d{4}|\\d{2})(?!\\d)`, "gi");
  while ((m = dmy.exec(s))) add(m, ymd(+m[3].replace("'", ""), MONTHS[m[2].toLowerCase()], +m[1]));
  const mdy = new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)`, "gi");
  while ((m = mdy.exec(s))) add(m, ymd(+m[3], MONTHS[m[1].toLowerCase()], +m[2]));
  const num = new RegExp(NUM_DATE_RE.source, "g");
  while ((m = num.exec(s))) {
    const a = +m[1], b = +m[2], y = +m[3];
    const asDmy = ymd(y, b, a);
    const asMdy = ymd(y, a, b);
    let pick: string | null;
    if (!asDmy || !asMdy || asDmy === asMdy) pick = asDmy ?? asMdy;
    else {
      const preferred = opts.docOrder === "mdy" ? asMdy : opts.docOrder === "dmy" ? asDmy : opts.preferDmy === false ? asMdy : asDmy;
      const other = preferred === asDmy ? asMdy : asDmy;
      pick = preferred;
      // a document is not dated after the mail that carries it: only then is the other reading taken
      if (!opts.docOrder && !opts.strongLocale && opts.mailDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.mailDate)) {
        const mail = Date.parse(opts.mailDate);
        const after = (d: string) => Date.parse(d) - mail > DAY_MS;
        if (after(preferred) && !after(other)) pick = other;
      }
    }
    add(m, pick);
  }
  if (!found.length) return null;
  found.sort((x, y) => x.index - y.index);
  return found[0];
}

// ---------------------------------------------------------------- labels

const BUYER_LABEL =
  /^(bill(?:ed)?\s*to(?:\s*party)?|invoice\s*to|invoiced\s*to|sold\s*to|ship(?:ped)?\s*to(?:\s*party)?|customer(?:\s*(?:name|details|information))?|buyer(?:\s*(?:name|details))?|client(?:\s*(?:name|details))?|recipient|consignee|to)\b\s*[:,-]?/i;
const SELLER_LABEL =
  /^(from|seller(?:\s*details)?|supplier(?:\s*details)?|vendor(?:\s*details)?|sold\s*by|issued\s*by|bill\s*from|business\s*information|company\s*information|service\s*provider|payee)\b\s*[:,-]?/i;
const PAYEE_LINE = /\b(beneficiary(?:\s+name)?|account\s+(?:holder(?:\s+name)?|name)|a\/c\s+holder(?:\s+name)?|payable\s+to|pay\s+to|in\s+favou?r\s+of|cheques?\s+payable\s+to)\b/i;
const PAYER_LINE = /\b(remitter(?:\s+name)?|debit\s+account(?:\s+name)?|from\s+account|ordering\s+customer|by\s+order\s+of|sender\s+name|paid\s+by|payer)\b/i;
const BLOCK_STOP =
  /^(#\s|s\.?\s*no|sr\.?\s*no|sl\.?\s*no|description|item|particulars|qty|quantity|hsn|sac\b|campaign|service\s+amount|amount\b|bank\b|payment\b|account\s+(?:no|number)|invoice\s|tax\s+invoice|terms\b|notes?\b|subtotal|sub\s+total|total\b|date\s+due|due\s+date|place\s+of\s+supply)/i;
const TITLE_CELL =
  /^(tax\s+invoice|invoice|proforma\s+invoice|pro-?forma(?:\s+invoice)?|receipt|payment\s+receipt|quotation|quote|estimate|credit\s+note|debit\s+note|refund|bill\s+of\s+supply|commercial\s+invoice|original(?:\s+for\s+recipient)?|duplicate|page\s+\d+(\s+of\s+\d+)?|\d+\s*\/\s*\d+|\(original.*\))\s*$/i;

function isBuyerLabel(c: string): RegExpExecArray | null {
  const m = BUYER_LABEL.exec(c);
  if (!m) return null;
  // "To" and "Customer" are only block labels when bare or followed by a colon / comma
  const rest = c.slice(m[1].length).trimStart();
  if (/^(to|customer|client|recipient)$/i.test(m[1]) && rest && !/^[:,]/.test(rest)) return null;
  if (/^customer\s*(id|no|number|code|ref)/i.test(c)) return null;
  return m;
}
function isSellerLabel(c: string): RegExpExecArray | null {
  const m = SELLER_LABEL.exec(c);
  if (!m) return null;
  if (/^from\s+(account|date|period|the)\b/i.test(c)) return null;
  if (/^from$/i.test(m[1]) && c.slice(m[0].length).trim() && !/[:]/.test(m[0])) {
    // "From 1 Nov to 30 Nov" is a period, not a block
    if (/^\s*\d|^\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(c.slice(m[0].length))) return null;
  }
  return m;
}

// ---------------------------------------------------------------- party blocks

type Region = { role: "buyer" | "seller"; labelLine: number; endLine: number; lo: number; hi: number; lines: string[]; label: string };

function findRegions(doc: Doc): Region[] {
  const out: Region[] = [];
  for (let i = 0; i < doc.cells.length; i++) {
    const row = doc.cells[i];
    for (let ci = 0; ci < row.length; ci++) {
      const cell = row[ci];
      const bm = isBuyerLabel(cell.text) ?? (/^(address|billing\s+address)\s*:?$/i.test(cell.text) && i < 30 ? /^(address|billing\s+address)\s*:?/i.exec(cell.text) : null);
      const sm = bm ? null : isSellerLabel(cell.text);
      const m = bm ?? sm;
      if (!m) continue;
      const role = bm ? "buyer" : "seller";
      const lines: string[] = [];
      const inline = cell.text.slice(m[0].length).trim();
      let hiIdx = ci + 1;
      if (inline) lines.push(inline);
      else if (row[ci + 1] && !isLabelish(row[ci + 1].text) && row[ci + 1].start - cell.end < 30) {
        lines.push(row[ci + 1].text);
        hiIdx = ci + 2;
      }
      let lo = cell.start - 2;
      // a heading indented over a left-aligned "Name : value" form ("        Bill To Party" / "Name   : X"): start at the form
      if (ci === 0) {
        for (let j = i + 1, seen = 0; j < doc.cells.length && seen < 2; j++) {
          if (!doc.cells[j].length) continue;
          seen++;
          const k = doc.cells[j].find((c) => c.start < lo && (NAME_KEY.test(c.text) || /^name\s*:/i.test(c.text)));
          if (k) {
            lo = k.start;
            break;
          }
        }
      }
      const hi = row[hiIdx] ? row[hiIdx].start : Infinity;
      let blank = 0;
      let end = i;
      for (let j = i + 1; j < doc.cells.length && j <= i + 10 && lines.length < 9; j++) {
        const inR = doc.cells[j].filter((c) => c.start >= lo - 3 && c.start < hi);
        if (!inR.length) {
          blank++;
          if (blank >= 2 && lines.length) break;
          if (blank > 3) break;
          continue;
        }
        const first = inR[0].text;
        if (BLOCK_STOP.test(first) || isBuyerLabel(first) || isSellerLabel(first) || NUMBER_LABEL_START.test(first)) break;
        if (j > i + 1 && blank >= 1 && lines.length >= 3) break;
        blank = 0;
        lines.push(inR.map((c) => c.text).join("  "));
        end = j;
      }
      out.push({ role, labelLine: i, endLine: end, lo, hi, lines, label: m[1] });
    }
  }
  return out;
}

const NUMBER_LABEL_START = /^(invoice\s*(no|number|num|#|date)|date\b|dated\b|due\b|inv\s*no)/i;
function isLabelish(c: string): boolean {
  return !!(isBuyerLabel(c) || isSellerLabel(c) || TITLE_CELL.test(c) || NUMBER_LABEL_START.test(c) || /^(gstin|pan|ein|vat|address|phone|email)\b/i.test(c));
}

const inRegion = (r: Region, line: number, col: number) => line >= r.labelLine && line <= r.endLine && col >= r.lo - 3 && col < r.hi;

const NAME_KEY = /^(name|company(?:\s+name)?)\s*:?$/i;

/** first line of a block that names a party ("Name : X" rows first); null when that line is ours */
function nameFromLines(lines: string[], isOwner: (s: string) => boolean): string | null {
  const parts = (l: string) => l.split(/ {2,}/).map((x) => x.trim()).filter(Boolean);
  // an explicit key/value form at the top of the block: "Name        : DL Example LLP"
  for (const l of lines.slice(0, 2)) {
    const p = parts(l);
    let v: string | null = null;
    if (p[0] && NAME_KEY.test(p[0]) && p[1]) v = p[1].replace(/^[\s:.-]+/, "");
    else {
      const m = /^(?:name|company\s+name)\s*:\s*(\S.*)$/i.exec(p[0] ?? "");
      if (m) v = m[1];
    }
    v = v?.replace(/[,;:]+$/, "").trim() ?? null;
    if (v && /[A-Za-z]{2}/.test(v)) return isOwner(v) ? null : v.slice(0, 120);
  }
  for (let k = 0; k < lines.length; k++) {
    const first = lines[k].split(/ {2,}/)[0];
    if (/^\s*:/.test(first)) continue; // ": Sector 5 (Springfield)": a wrapped key/value continuation
    let s = first.replace(/^(name|company(?:\s+name)?|m\/s\.?|messrs\.?)\s*[:.-]?\s*/i, "").trim();
    s = s.replace(/[,;:]+$/, "").trim();
    if (!/[A-Za-z]{2}/.test(s)) continue;
    if (/@|^(address|addr|phone|ph|tel|mobile|email|e-mail|gstin|gst|pan|ein|vat|state|pin|code|contact)\b/i.test(s)) continue;
    if ((s.match(/\d/g) ?? []).length > 4 || s.split(/\s+/).length > 9 || /[,;]\s.*[,;]\s/.test(s)) continue;
    // a lone word that is also part of the block's address ("Springfield") is a city, not a name
    if (!/\s/.test(s) && lines.some((l, j) => j !== k && new RegExp(`(?<![A-Za-z@.])${escapeRe(s)}(?![A-Za-z@.])`, "i").test(l))) continue; // (not its mail domain)
    if (isOwner(s)) return null;
    // "ACME TECHNOLOGIES PRIVATE" + "LIMITED" wrapped onto the next line
    const next = lines[k + 1]?.split(/ {2,}/)[0].trim();
    if (next && /^(private\s+)?(limited|ltd\.?|llc|llp|inc\.?|pvt\.?\s*ltd\.?|corporation|corp\.?)$/i.test(next)) s = `${s} ${next}`;
    return s.slice(0, 120);
  }
  return null;
}

// ---------------------------------------------------------------- owner companies

export type Suffix = "llc" | "llp" | "pvtltd" | "pteltd" | "ltd" | "inc" | "corp" | "gmbh" | "ou" | "co";
const SUFFIX_ALT =
  "l\\.?\\s?l\\.?\\s?c\\.?|l\\.?\\s?l\\.?\\s?p\\.?|p(?:vt|rivate)\\.?\\s*l(?:td|imited)\\.?|pte\\.?\\s*l(?:td|imited)\\.?|l(?:td|imited)\\.?|inc(?:orporated)?\\.?|corp(?:oration)?\\.?|gmbh|o[üu]|co\\.";
export function canonSuffix(s: string): Suffix | null {
  const t = s.toLowerCase().replace(/[^a-zü]/g, "");
  if (t === "llc") return "llc";
  if (t === "llp") return "llp";
  if (/^p(vt|rivate)l(td|imited)$/.test(t)) return "pvtltd";
  if (/^ptel(td|imited)$/.test(t)) return "pteltd";
  if (/^l(td|imited)$/.test(t)) return "ltd";
  if (/^inc(orporated)?$/.test(t)) return "inc";
  if (/^corp(oration)?$/.test(t)) return "corp";
  if (t === "gmbh") return "gmbh";
  if (t === "ou" || t === "oü") return "ou";
  if (t === "co") return "co";
  return null;
}
/** two legal suffixes that can name the same company ("Pvt Ltd" / "Limited", "Inc" / "Corp"); "LLC" / "LLP" never */
export function compatible(a: Suffix, b: Suffix): boolean {
  if (a === b) return true;
  const ltd = ["pvtltd", "ltd", "pteltd"];
  if (ltd.includes(a) && ltd.includes(b)) return true;
  const us = ["inc", "corp"];
  return us.includes(a) && us.includes(b);
}
/** "DL Minds L.L.C." → { rest: "DL Minds", suffix: "llc" } (a name that is only a suffix keeps it as its rest) */
export function splitLegalSuffix(name: string): { rest: string; suffix: Suffix | null } {
  const re = new RegExp(`[\\s,.]*(${SUFFIX_ALT})\\s*$`, "i");
  const t = name.trim();
  const m = re.exec(t);
  if (m && m.index > 0) return { rest: t.slice(0, m.index), suffix: canonSuffix(m[1]) };
  return { rest: t, suffix: null };
}
/** "DL Minds L.L.C." → { core: ["dl","minds"], suffix: "llc" } */
function splitName(name: string): { core: string[]; suffix: Suffix | null } {
  const { rest, suffix } = splitLegalSuffix(name);
  const core = rest.toLowerCase().replace(/&/g, " and ").split(/[^a-z0-9]+/).filter(Boolean);
  return { core, suffix };
}
const normId = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

type Mention = { companyId: string | null; line: number; col: number; strength: number; how: string; text: string; suffixConflict?: string };

type Owner = { c: RuleCompany; res: { re: RegExp; core: string }[]; suffixes: Suffix[]; ids: string[]; cores: string[] };
function prepareOwners(companies: RuleCompany[]): Owner[] {
  return companies.map((c) => {
    const parts = c.names.filter(Boolean).map(splitName).filter((p) => p.core.length);
    const suffixes = [...new Set(parts.map((p) => p.suffix).filter((s): s is Suffix => !!s))];
    const cores = [...new Set(parts.map((p) => p.core.join("")))];
    const res = [...new Set(parts.map((p) => p.core.join(" ")))].map((core) => ({
      core: core.replace(/ /g, ""),
      re: new RegExp(
        `(?<![A-Za-z0-9@._-])${core.split(" ").map((w) => (w === "and" ? "(?:and|&)" : escapeRe(w))).join("[\\s.,&'-]*")}(?![A-Za-z0-9])((?:[\\s,.]*)(?:${SUFFIX_ALT})(?![A-Za-z]))?`,
        "gi",
      ),
    }));
    return { c, res, suffixes, ids: c.taxIds.map(normId).filter((x) => x.length >= 5), cores };
  });
}

const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const PAN_RE = /\b[A-Z]{3}[ABCFGHLJPTK][A-Z]\d{4}[A-Z]\b/g;
const EIN_RE = /(?<!\d)(?<!\d-)\d{2}-\d{7}(?![\d-])/g;
const UEN_RE = /\b(?:(?:19|20)\d{7}[A-Z]|[TSR]\d{2}[A-Z]{2}\d{4}[A-Z])\b/g;
const VAT_RE = /\b(?:VAT|TRN|ABN|UEN|TIN|Tax\s*ID|Tax\s*Reg(?:istration)?)\s*(?:No\.?|Number|Reg(?:istration)?(?:\s*No\.?)?|ID|#)?\s*[:.-]?\s*([A-Z]{0,2}\s?\d[\dA-Z\- ]{5,16}[\dA-Z])/gi;

type TaxIdHit = { id: string; kind: "gstin" | "pan" | "ein" | "uen" | "vat"; line: number; col: number };
function findTaxIds(doc: Doc): TaxIdHit[] {
  const out: TaxIdHit[] = [];
  const seen = new Set<string>();
  doc.lines.forEach((ln, i) => {
    const push = (id: string, kind: TaxIdHit["kind"], col: number) => {
      const n = normId(id);
      const k = `${n}|${i}`;
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ id: n, kind, line: i, col });
    };
    let m: RegExpExecArray | null;
    for (const [re, kind] of [[GSTIN_RE, "gstin"], [PAN_RE, "pan"], [EIN_RE, "ein"], [UEN_RE, "uen"]] as const) {
      re.lastIndex = 0;
      while ((m = re.exec(ln))) {
        if (kind === "ein" && /(phone|ph|tel|mobile|fax|account|a\/c|routing|aba)\s*[:.]?\s*[-]?$/i.test(ln.slice(0, m.index))) continue;
        push(m[0], kind, m.index);
      }
    }
    VAT_RE.lastIndex = 0;
    while ((m = VAT_RE.exec(ln))) {
      const v = m[1].trim().split(/ {2,}/)[0];
      if (normId(v).length >= 6 && /\d{4}/.test(v)) push(v, "vat", m.index);
    }
  });
  return out;
}
function idMatches(docId: string, ownerId: string): number {
  if (docId === ownerId) return 1;
  const pan = (g: string) => (/^\d{2}[A-Z]{5}\d{4}[A-Z]/.test(g) && g.length === 15 ? g.slice(2, 12) : g.length === 10 ? g : null);
  const a = pan(docId), b = pan(ownerId);
  if (a && b && a === b) return 0.95;
  return 0;
}

/** a name that differs from one of ours only by its legal suffix ("X LLP" when "X LLC" is ours), with its position */
type SiblingMention = { line: number; col: number; text: string };

/** owner companies named in the document, with positions; `siblings` collects names that differ only by legal suffix */
function findMentions(doc: Doc, owners: Owner[], ids: TaxIdHit[], notes: string[], siblings: SiblingMention[] = []): Mention[] {
  const out: Mention[] = [];
  // tax ids
  for (const h of ids)
    for (const o of owners)
      for (const oid of o.ids) {
        const s = idMatches(h.id, oid);
        if (s) out.push({ companyId: o.c.id, line: h.line, col: h.col, strength: s, how: `tax id ${h.kind.toUpperCase()}`, text: h.id });
      }
  // names
  const coreOwners = new Map<string, Owner[]>();
  for (const o of owners) for (const core of o.cores) coreOwners.set(core, [...(coreOwners.get(core) ?? []), o]);
  const conflicts = new Set<string>();
  doc.lines.forEach((ln, i) => {
    const seenAt = new Set<string>();
    for (const o of owners)
      for (const { re, core } of o.res) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(ln))) {
          const after = ln.slice(m.index + m[0].length, m.index + m[0].length + 6);
          if (!m[1] && /^\.(com|in|co|net|org|io|us)\b/i.test(after)) continue; // a domain: contact@example.com
          if (/@/.test(ln.slice(Math.max(0, m.index - 1), m.index))) continue;
          const docSuffix = m[1] ? canonSuffix(m[1]) : null;
          const sharing = coreOwners.get(core) ?? [o];
          if (docSuffix) {
            if (o.suffixes.length && !o.suffixes.some((s) => compatible(s, docSuffix))) {
              // "DL Minds LLP" is not "DL Minds LLC": never a match for this company
              if (!sharing.some((x) => x.suffixes.some((s) => compatible(s, docSuffix)))) {
                conflicts.add(m[0].trim());
                if (!siblings.some((x) => x.line === i && x.col === m!.index)) siblings.push({ line: i, col: m.index, text: m[0].trim() });
              }
              continue;
            }
            const key = `${o.c.id}|${m.index}`;
            if (seenAt.has(key)) continue;
            seenAt.add(key);
            out.push({ companyId: o.c.id, line: i, col: m.index, strength: 0.9, how: "name", text: m[0].trim() });
          } else {
            const key = `core|${core}|${m.index}`;
            if (seenAt.has(key)) continue;
            seenAt.add(key);
            // a bare core name ("DL Minds") is shared by every company with that core
            if (sharing.length === 1) out.push({ companyId: o.c.id, line: i, col: m.index, strength: 0.65, how: "name without suffix", text: m[0].trim() });
            else out.push({ companyId: null, line: i, col: m.index, strength: 0.6, how: `ambiguous name (${sharing.map((x) => x.c.id).join(",")})`, text: m[0].trim() });
          }
        }
      }
  });
  for (const c of conflicts) notes.push(`The document names "${c}", which differs from your companies' names only by its legal suffix; it was not treated as yours.`);
  // fuzzy (OCR dropped letters): only when nothing matched exactly and no sibling ("DL Minds LLP") was named.
  // An exact core spelling is never a fuzzy hit: the exact pass skipped it on purpose (a domain, a suffix conflict).
  if (!out.length && !conflicts.size) {
    doc.lines.forEach((ln, i) => {
      const toks: { w: string; col: number }[] = [];
      for (let m = /[A-Za-z0-9]+/g, x = m.exec(ln); x; x = m.exec(ln)) toks.push({ w: x[0].toLowerCase(), col: x.index });
      for (const o of owners)
        for (const core of o.cores) {
          if (core.length < 5) continue;
          for (let a = 0; a < toks.length; a++) {
            let joined = "";
            for (let b = a; b < toks.length && b < a + 4; b++) {
              joined += toks[b].w;
              if (joined.length > core.length + 2) break;
              const dist = Math.abs(joined.length - core.length) <= 2 ? lev(joined, core) : Infinity;
              if (dist >= 1 && dist <= Math.max(1, Math.floor(core.length / 7))) {
                const sfx = canonSuffix(toks[b + 1]?.w ?? "");
                if (sfx && o.suffixes.length && !o.suffixes.some((s) => compatible(s, sfx))) continue;
                out.push({ companyId: (coreOwners.get(core)?.length ?? 1) > 1 && !sfx ? null : o.c.id, line: i, col: toks[a].col, strength: 0.45, how: "similar name", text: joined });
              }
            }
          }
        }
    });
  }
  return out;
}

function lev(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}

// ---------------------------------------------------------------- labelled values

/** text that follows a label: rest of the cell, else the next cell on the line, else the cell below */
function valuesAfter(doc: Doc, re: RegExp, opts: { below?: boolean } = {}): { value: string; line: number; label: string; inline: boolean }[] {
  const out: { value: string; line: number; label: string; inline: boolean }[] = [];
  for (let i = 0; i < doc.cells.length; i++) {
    const row = doc.cells[i];
    for (let ci = 0; ci < row.length; ci++) {
      const cell = row[ci];
      const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
      for (let m = g.exec(cell.text); m; m = g.exec(cell.text)) {
        if (m[0].length === 0) {
          g.lastIndex++;
          continue;
        }
        const rest = cell.text.slice(m.index + m[0].length).replace(/^[\s:#.\-–=]*/, "");
        if (rest) out.push({ value: rest, line: i, label: m[0], inline: true });
        else if (row[ci + 1] && row[ci + 1].start - cell.end < 45 && !isLabelish(row[ci + 1].text)) out.push({ value: row[ci + 1].text.replace(/^[\s:#\-–=]+/, ""), line: i, label: m[0], inline: false });
        else if (opts.below !== false) {
          for (let j = i + 1; j < Math.min(doc.cells.length, i + 3); j++) {
            const under = doc.cells[j].find((c) => c.start <= cell.end + 2 && c.end >= cell.start - 2);
            if (under) {
              out.push({ value: under.text, line: j, label: m[0], inline: false });
              break;
            }
          }
        }
      }
    }
  }
  return out;
}

function cleanNumber(v: string): string | null {
  const t = v.trim().replace(/^(no\.?|number|#)\s*[:.]?\s*/i, "");
  const m = /^([A-Za-z0-9][A-Za-z0-9/_.\-]*[A-Za-z0-9]|[0-9])(?: (\d{1,8})(?![\d/.-]))?/.exec(t);
  if (!m) return null;
  let s = m[1];
  if (m[2] && !/\d/.test(s)) s = `${s} ${m[2]}`; // "SMV-G-SIDA 178"
  if (!/\d/.test(s) || s.length > 40) return null;
  const asDate = parseDateIn(s);
  if (asDate && asDate.index === 0 && asDate.length === s.length) return null;
  if (new RegExp(GSTIN_RE.source).test(s) || new RegExp(`^${PAN_RE.source}$`).test(s)) return null;
  if (/^\d{1,2}$/.test(s)) return null; // a page / line number
  return s;
}

const NUMBER_LABELS: { re: RegExp; conf: number; name: string }[] = [
  { re: /\b(?:tax\s+)?invoice\s*(?:no\.?|number|num\.?|nbr\.?|#|id)(?![a-z])/i, conf: 0.92, name: "Invoice Number" },
  { re: /\binv\.?\s*(?:no\.?|#|number)(?![a-z])/i, conf: 0.85, name: "Inv No" },
  { re: /\bbill\s*(?:no\.?|number|#)(?![a-z])/i, conf: 0.8, name: "Bill No" },
  { re: /\breceipt\s*(?:no\.?|number|#)(?![a-z])/i, conf: 0.7, name: "Receipt No" },
  { re: /\bdocument\s*(?:no\.?|number|#)(?![a-z])/i, conf: 0.7, name: "Document No" },
  { re: /\b(?:proforma\s+invoice|pro-forma\s+invoice|quotation|estimate)\s*(?:no\.?|number|#)?(?=\s*[A-Z]*\d)/i, conf: 0.7, name: "document title" },
  { re: /^#/, conf: 0.75, name: "#" },
];

// ---------------------------------------------------------------- amount in words

const SMALL: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALE: Record<string, number> = { hundred: 100, thousand: 1_000, lakh: 100_000, lakhs: 100_000, lac: 100_000, lacs: 100_000, crore: 10_000_000, crores: 10_000_000, million: 1_000_000, billion: 1_000_000_000 };

function wordsToInt(words: string[]): number | null {
  let total = 0, cur = 0, seen = false;
  for (const w of words) {
    if (w === "and") continue;
    if (w in SMALL) {
      cur += SMALL[w];
      seen = true;
    } else if (w === "hundred") cur = (cur || 1) * 100;
    else if (w in SCALE) {
      total += (cur || 1) * SCALE[w];
      cur = 0;
    } else return null;
  }
  return seen || total ? total + cur : null;
}

/** "Seventy Thousand Two Hundred Sixty Rupees And Seventy Four Paise Only" → 7026074n (minor units), or null */
export function amountInWords(text: string): bigint | null {
  const WORD = `(?:${[...Object.keys(SMALL), ...Object.keys(SCALE)].join("|")})`;
  const run = new RegExp(`\\b${WORD}(?:[\\s-]+(?:and[\\s-]+)?${WORD})*\\b`, "gi");
  const t = text.replace(/\s+/g, " ");
  for (let m = run.exec(t); m; m = run.exec(t)) {
    const words = m[0].toLowerCase().split(/[\s-]+/);
    if (words.filter((w) => w !== "and").length < 2 && !words.some((w) => w in SCALE)) continue;
    const before = t.slice(Math.max(0, m.index - 40), m.index);
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 60);
    if (!/(rupees?|dollars?|euros?|pounds?|inr|usd|eur|in\s+words|amount)\s*[:.-]?\s*$/i.test(before) && !/^\s*(rupees?|dollars?|euros?|pounds?|only)\b/i.test(after)) continue;
    const major = wordsToInt(words);
    if (major === null || major <= 0) continue;
    let minor = 0;
    const frac = new RegExp(`^\\s*(?:rupees?|dollars?|euros?|pounds?)?\\s*(?:and\\s+)?(${WORD}(?:[\\s-]+${WORD})*)\\s+(paise|cents?|pence)\\b`, "i").exec(after);
    if (frac) minor = wordsToInt(frac[1].toLowerCase().split(/[\s-]+/)) ?? 0;
    if (minor >= 100) minor = 0;
    return BigInt(major) * BigInt(100) + BigInt(minor);
  }
  return null;
}

// ---------------------------------------------------------------- columnar tables

/** "GST   0.00", "Tax: $0.00", "@ 0.00": an explicit zero after a tax label (rates already removed) */
const ZERO_TAX_RE = /^[\s:@=-]*(?:\(\s*\)\s*)?(?:[A-Z]{3}\s*|[$€£₹]\s*)?0(?:[.,]0{1,2})?\s*$/;

/** a table cell that holds only a figure: "40661", "3,659.00", "₹ 7,319" */
function cellAmount(t: string): bigint | null {
  const s = t.replace(/^(?:[$€£₹]|Rs\.?|INR|USD)\s*/i, "").replace(/\/-$/, "").trim();
  if (!/^(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?$/.test(s)) return null;
  const n = toMinor(s.replace(/,/g, ""));
  return n > BigInt(0) ? n : null;
}

type ColHit = { minor: bigint; label: string; name: string };
/**
 * Figures for column labels that have none on their own line. Item-table headings: the amount in the label's column of
 * the "Totals" row (the figures may sit on the line just above or below the word). Summary headings ("GST Total"): the
 * first of the next few lines with a figure in that column.
 */
function readColumns(doc: Doc, labels: { line: number; cell: Cell; kind: "sub" | "tax" | "taxTotal"; name: string; label: string }[]) {
  const inCol = (row: Cell[], c: Cell): bigint | null => {
    let best: { v: bigint; d: number } | null = null;
    for (const x of row) {
      if (x.end < c.start - 4 || x.start > c.end + 4) continue;
      const v = cellAmount(x.text);
      if (v === null) continue;
      const d = Math.abs((x.start + x.end) / 2 - (c.start + c.end) / 2);
      if (!best || d < best.d) best = { v, d };
    }
    return best?.v ?? null;
  };
  const figureRow = (j: number) => !!doc.cells[j]?.length && doc.cells[j].every((x) => cellAmount(x.text) !== null);
  const fromTotalsRow = (l: { line: number; cell: Cell }): bigint | null => {
    for (let j = l.line + 1; j < Math.min(doc.cells.length, l.line + 26); j++) {
      const row = doc.cells[j];
      if (!row.length || !/^totals?\s*:?$/i.test(row[0].text)) continue;
      const rows = [row, ...(figureRow(j - 1) ? [doc.cells[j - 1]] : []), ...(figureRow(j + 1) ? [doc.cells[j + 1]] : [])];
      for (const r of rows) {
        const v = inCol(r, l.cell);
        if (v !== null) return v;
      }
      return null;
    }
    return null;
  };
  const fromBelow = (l: { line: number; cell: Cell }): bigint | null => {
    for (let j = l.line + 1, seen = 0; j < doc.cells.length && seen < 8; j++) {
      if (!doc.cells[j].length) continue;
      seen++;
      const v = inCol(doc.cells[j], l.cell);
      if (v !== null) return v;
    }
    return null;
  };
  let sub: ColHit | null = null;
  let taxTotal: ColHit | null = null;
  const taxes: ColHit[] = [];
  for (const l of labels) {
    const v = fromTotalsRow(l) ?? (l.kind === "taxTotal" ? fromBelow(l) : null);
    if (v === null) continue;
    if (l.kind === "sub") sub ??= { minor: v, label: l.label, name: "" };
    else if (l.kind === "taxTotal") taxTotal ??= { minor: v, label: l.label, name: l.name };
    else if (!taxes.some((t) => t.name === l.name)) taxes.push({ minor: v, label: l.label, name: l.name });
  }
  // the same tax named twice (item table + summary box) is counted once; rate-less names keep the tax's short name
  return { sub, taxTotal, taxes: taxes.map((t) => ({ ...t, name: t.name.replace(/^SALES TAX$/, "Sales Tax").replace(/^TAX(ES)?$/, "Tax") })) };
}

// ---------------------------------------------------------------- the parser

const KIND_TITLE: [RegExp, RuleKind][] = [
  [/^(pro-?\s?forma)(\s+invoice)?\b/i, "proforma"],
  [/^(quotation|quote|estimate|price\s+quote)\b/i, "quote"],
  [/^(payment\s+receipt|receipt|cash\s+receipt|money\s+receipt)\b/i, "receipt"],
  [/^tax\s+invoice\b/i, "tax_invoice"],
  [/^(invoice|commercial\s+invoice|bill\s+of\s+supply|sales\s+invoice|gst\s+invoice)\b/i, "invoice"],
  [/^(credit\s+note|debit\s+note|refund)\b/i, "unknown"],
];

function detectKind(doc: Doc, notes: string[]): { kind: RuleKind; titled: boolean } {
  const t = doc.text;
  const top = doc.lines.slice(0, 40);
  // payment proofs: bank transfer confirmations, inward remittance advices
  let pp = 0;
  for (const re of [
    /\btransfer\s+mode\b/i,
    /\btransaction\s+(reference|ref\.?|id|status|date)\b/i,
    /\bamount\s+transfer(red)?\b/i,
    /\b(NEFT|RTGS|IMPS)\b/,
    /\bUTR\b/,
    /\b(payment|transfer|transaction)\s+(successful|completed|confirmation|initiated)\b/i,
    /\b(debit|from)\s+account\b/i,
    /\bbeneficiary\s+(name|account|details)\b/i,
    /\b(inward\s+remittance|remittance\s+(advice|certificate)|remitter\s+name|fira|birc)\b/i,
    /\bfunds?\s+(received|transfer)\b/i,
    /\btransfer\s+(details|status|channel|date)\b/i,
  ])
    if (re.test(t)) pp++;
  const invNo = NUMBER_LABELS.slice(0, 3).some((l) => l.re.test(t));
  if (pp >= 3 && !invNo) return { kind: "payment_proof", titled: true };
  if (isBankStatement(t)) return { kind: "statement", titled: true };
  // a title cell near the top
  for (let i = 0; i < Math.min(top.length, 30); i++) {
    for (const c of doc.cells[i]) {
      for (const [re, kind] of KIND_TITLE) {
        if (!re.test(c.text)) continue;
        // "Invoice number …" / "Invoice Date" are labels, not titles
        if (/^(tax\s+)?invoice\s*(no|number|num|#|date|to|id|amount|total|period|details)/i.test(c.text)) continue;
        if (/^receipt\s*(no|number|#|date)/i.test(c.text)) continue;
        if (/^estimate[ds]?\s+(time|delivery|tax)/i.test(c.text)) continue;
        if (kind === "unknown") notes.push(`The document is a ${c.text.toLowerCase().split(/\s+/).slice(0, 2).join(" ")}, not an invoice.`);
        return { kind, titled: true };
      }
    }
  }
  if (/\bpro-?\s?forma\s+invoice\b/i.test(t)) return { kind: "proforma", titled: false };
  if (/\btax\s+invoice\b/i.test(t) && !/\bnot\s+a\s+tax\s+invoice\b/i.test(t)) return { kind: "tax_invoice", titled: false };
  if (isInvoiceLike(t) && /\binvoice\b/i.test(t)) return { kind: "invoice", titled: false };
  if (/\b(quotation|estimate)\b/i.test(top.join("\n"))) return { kind: "quote", titled: false };
  if (/\breceipt\b/i.test(top.join("\n")) && /\b(amount\s+paid|paid\s+on|date\s+paid)\b/i.test(t)) return { kind: "receipt", titled: false };
  if (isInvoiceLike(t)) return { kind: "invoice", titled: false };
  return { kind: "unknown", titled: false };
}

const CURRENCIES = ["USD", "INR", "EUR", "GBP", "SGD", "AED", "CAD", "AUD", "CHF", "JPY", "HKD", "NZD"];

/**
 * Reads an invoice-like document's text with rules (no AI). `companies` are the owner's companies; `hints` come
 * from the bank line / mail / learned vendor profile. Every field carries a 0..1 confidence and where it came from.
 */
export function parseInvoiceText(rawText: string, companies: RuleCompany[], hints: RuleHints = {}): RuleResult {
  const notes: string[] = [];
  const text = normalizeText(rawText ?? "");
  const doc = makeDoc(text);
  const owners = prepareOwners(companies);
  const hintCompany = hints.companyId ? companies.find((c) => c.id === hints.companyId) : undefined;

  // ---- kind
  const { kind: kind0, titled } = detectKind(doc, notes);
  let kind = kind0;

  // ---- currency (needed for date order and "$")
  const curLabel = /\bcurrency\s*(?:code)?\s*[:-]?\s*([A-Z]{3})\b/i.exec(text);
  const hintCur = (hints.currency || hints.vendor?.currency || hintCompany?.currency || "").toUpperCase() || undefined;
  const money = findMoney(text, { defaultCurrency: curLabel?.[1]?.toUpperCase() ?? hintCur });
  let currency: RuleField<string | null> = none(null);
  if (curLabel && CURRENCIES.includes(curLabel[1].toUpperCase())) currency = field(curLabel[1].toUpperCase(), 0.95, "label 'Currency'");
  else {
    const tally = new Map<string, number>();
    for (const m of money) if (m.currency) tally.set(m.currency, (tally.get(m.currency) ?? 0) + (m.kind === "total" ? 3 : 1));
    const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) currency = field(best[0], tally.size === 1 ? 0.9 : 0.7, "symbols next to amounts");
    else {
      const codes = new Map<string, number>();
      for (const c of CURRENCIES) {
        const n = (text.match(new RegExp(`\\b${c}\\b`, "g")) ?? []).length;
        if (n) codes.set(c, n);
      }
      const bc = [...codes.entries()].sort((a, b) => b[1] - a[1])[0];
      if (bc) currency = field(bc[0], 0.7, "currency code in text");
      else if (/\b(rupees?|GSTIN|CGST|SGST|IGST)\b/i.test(text)) currency = field("INR", 0.65, "Indian tax terms");
      else if (hintCur) currency = field(hintCur, 0.4, hints.currency ? "bank account" : "company / vendor default");
    }
  }
  if (currency.value && hints.currency && currency.value !== hints.currency.toUpperCase() && currency.confidence >= 0.7)
    notes.push(`The document is in ${currency.value}; the bank account is in ${hints.currency.toUpperCase()}.`);
  const cur = currency.value ?? hintCur;
  // day/month order: the document's own unambiguous dates, else its locale (Indian tax ids / IFSC, a DMY currency)
  const indianDoc = /\b(GSTIN?|IFSC)\b/i.test(text) || new RegExp(GSTIN_RE.source).test(text);
  const preferDmy = indianDoc ? true : cur ? cur !== "USD" : true;
  const strongLocale = indianDoc || (!!currency.value && currency.confidence >= 0.65 && ["INR", "EUR", "GBP", "SGD"].includes(currency.value));
  const docOrder = docDateOrder(text);

  // ---- invoice number
  let invoiceNumber: RuleField<string | null> = none(null);
  const numberLabels = [...NUMBER_LABELS];
  if (hints.vendor?.numberLabel?.trim()) {
    const lbl = hints.vendor.numberLabel.trim().slice(0, 60);
    numberLabels.unshift({ re: new RegExp(`(?<![A-Za-z])${escapeRe(lbl).replace(/\\?\s+/g, "\\s*")}`, "i"), conf: 0.95, name: lbl });
  }
  for (const L of numberLabels) {
    if (invoiceNumber.value) break;
    const vals = valuesAfter(doc, L.re);
    for (const v of vals) {
      if (L.name === "#" && v.line > 25) continue;
      const n = cleanNumber(v.value);
      if (!n) continue;
      invoiceNumber = field(n, L.conf - (v.inline ? 0 : 0.05), `label '${L.name}'`);
      break;
    }
  }
  // "#9486" printed alone under the title
  if (!invoiceNumber.value) {
    for (let i = 0; i < Math.min(doc.lines.length, 25); i++) {
      const m = /^\s*#\s?([A-Z0-9][A-Z0-9/_.-]*\d[A-Z0-9/_.-]*)\s*$/i.exec(doc.lines[i]);
      if (m) {
        invoiceNumber = field(m[1], 0.6, "'#' near the title");
        break;
      }
    }
  }

  // ---- dates
  const dateOpts: DateOpts = { preferDmy, mailDate: hints.mailDate, docOrder, strongLocale };
  let issueDate: RuleField<string | null> = none(null);
  let dueDate: RuleField<string | null> = none(null);
  const DATE_LABEL =
    /(due\s+date|date\s+due|payment\s+due(?:\s+date)?|due\s+(?:on|by)|pay\s+by|invoice\s+date|date\s+of\s+(?:issue|invoice)|issue\s+date|date\s+issued|issued\s+(?:on|date)|bill\s+date|receipt\s+date|date\s+paid|paid\s+on|valid\s+(?:until|till)|expiry\s+date|dated|date)(?![a-z])/gi;
  const SKIP_BEFORE_DATE = /\b(delivery|order|ship(?:ping)?|supply|start|end|expiry|birth|transaction|value|posting|accepted|processed|po|from|to|period)\s*$/i;
  type DateHit = { iso: string; conf: number; label: string };
  const issues: DateHit[] = [];
  const dues: DateHit[] = [];
  for (const v of valuesAfter(doc, DATE_LABEL)) {
    const label = v.label.toLowerCase().replace(/\s+/g, " ");
    const lineText = doc.lines[v.line];
    const at = lineText.toLowerCase().indexOf(label);
    if (label === "date" && at >= 0 && SKIP_BEFORE_DATE.test(lineText.slice(0, at))) continue;
    if (label === "date" && at >= 0 && /^\s*(of\s+(birth|supply)|range|due|paid)/i.test(lineText.slice(at + 4))) continue;
    if (/^(valid|expiry)/.test(label)) continue;
    const d = parseDateIn(v.value.slice(0, 40), dateOpts);
    if (!d || d.index > 4) continue;
    const isDue = /due|pay by/.test(label);
    const conf = isDue ? 0.85 : /invoice date|date of issue|issue date|date issued|issued|bill date|date of invoice/.test(label) ? 0.9 : /paid|receipt/.test(label) ? 0.75 : 0.75;
    (isDue ? dues : issues).push({ iso: d.iso, conf: conf - (v.inline ? 0 : 0.05), label: v.label.trim() });
  }
  issues.sort((a, b) => b.conf - a.conf);
  if (issues[0]) issueDate = field(issues[0].iso, issues[0].conf, `label '${issues[0].label}'`);
  dues.sort((a, b) => b.conf - a.conf);
  if (dues[0]) dueDate = field(dues[0].iso, dues[0].conf, `label '${dues[0].label}'`);
  if (!dueDate.value) {
    const m = /\bdue\s+(?:on\s+)?(.{6,24})/i.exec(text);
    const d = m ? parseDateIn(m[1], dateOpts) : null;
    if (d && d.index === 0) dueDate = field(d.iso, 0.6, "'due …' sentence");
  }
  if (!issueDate.value) {
    const topText = doc.lines.slice(0, 25).join("\n");
    const d = parseDateIn(topText, dateOpts);
    if (d) issueDate = field(d.iso, 0.4, "first date near the top");
  }
  if (issueDate.value && dueDate.value && dueDate.value < issueDate.value) {
    notes.push(`Due date ${dueDate.value} is before the issue date; ignored.`);
    dueDate = none(null, "before issue date");
  }

  // ---- money
  let subtotal: RuleField<string | null> = none(null);
  let taxTotal: RuleField<string | null> = none(null);
  const taxBreakdown: Record<string, string> = {};
  let tds: string | null = null;
  let subMinor: bigint | null = null;
  let taxMinor = BigInt(0);
  let explicitTax: bigint | null = null;
  const SUB_RE = /\b(sub[\s-]?total|taxable\s+(?:value|amount)|net\s+amount\s+before\s+(?:gst|tax|vat)|amount\s+before\s+(?:tax|gst|vat)|total\s+before\s+tax|total\s+taxable(?:\s+value)?|total\s+excl(?:uding|\.)?\s+(?:tax|gst|vat))\b/i;
  const TAX_RE = /(?<![A-Za-z])(CGST|SGST|UTGST|IGST|GST|VAT|sales\s+tax|(?:total\s+)?tax(?:es)?|tds)(?![A-Za-z])/i;
  /** labels of a columnar table ("Taxable Value | SGST | CGST" over a "Totals" row): read after the inline pass */
  type ColLabel = { line: number; cell: Cell; kind: "sub" | "tax" | "taxTotal"; name: string; label: string };
  const colLabels: ColLabel[] = [];
  for (let i = 0; i < doc.lines.length; i++) {
    const ln = doc.lines[i];
    const sm = SUB_RE.exec(ln);
    let subInline = false;
    if (sm && subMinor === null) {
      const seg = ln.slice(sm.index + sm[0].length);
      const fm = findMoney(seg, { defaultCurrency: cur });
      if (fm.length >= 1 && fm.length <= 2) {
        subMinor = fm[fm.length - 1].minor;
        subtotal = field(fromMinor(subMinor), 0.8, `label '${sm[1]}'`);
        subInline = true;
      } else if (!fm.length) {
        const cell = doc.cells[i].find((c) => c.start <= sm.index && c.end >= sm.index + sm[0].length);
        if (cell) colLabels.push({ line: i, cell, kind: "sub", name: "", label: sm[1] });
      }
    }
    if (sm && (subInline || subMinor !== null)) continue;
    for (const c of doc.cells[i]) {
      const tm = TAX_RE.exec(c.text);
      if (!tm || tm.index > 3) continue;
      const name = tm[1].toUpperCase().replace(/\s+/g, " ");
      if (/TAX\s*INVOICE|TAX\s*(ID|NO|REG)|GST\s*(NO|REG|NUMBER)|VAT\s*(NO|REG|NUMBER)/i.test(c.text)) continue;
      const restOfLine = ln.slice(c.start + tm.index + tm[0].length);
      const noRates = restOfLine.replace(/\b\d{1,2}(\.\d+)?\s*%/g, " ");
      const fm = findMoney(noRates, { defaultCurrency: cur });
      const isTotal = /TOTAL/.test(name) || /\btotal\b/i.test(c.text);
      let amt: bigint;
      if (fm.length >= 1 && fm.length <= 2) amt = fm[fm.length - 1].minor;
      else if (!fm.length && ZERO_TAX_RE.test(noRates)) amt = BigInt(0); // "GST   0.00": zero-rated, not unknown
      else {
        // a column heading with no figure on its line: maybe a table whose figures sit in a "Totals" row below
        if (!fm.length && name !== "TDS" && !/\d/.test(noRates)) colLabels.push({ line: i, cell: c, kind: isTotal ? "taxTotal" : "tax", name, label: c.text });
        continue;
      }
      if (name === "TDS") {
        if (amt > BigInt(0)) tds = fromMinor(amt);
        break;
      }
      if (isTotal) {
        explicitTax = amt;
        break;
      }
      const rate = /(\d{1,2}(?:\.\d+)?)\s*%/.exec(restOfLine.slice(0, 40)) ?? /(\d{1,2}(?:\.\d+)?)\s*%/.exec(c.text);
      const short = name.replace(/^SALES TAX$/, "Sales Tax").replace(/^TAX(ES)?$/, "Tax");
      const key = rate ? `${short} ${rate[1]}%` : short;
      if (!(key in taxBreakdown)) {
        taxBreakdown[key] = fromMinor(amt);
        taxMinor += amt;
      }
      break;
    }
  }
  if (explicitTax !== null) taxTotal = field(fromMinor(explicitTax), 0.85, "label 'Total Tax'");
  else if (Object.keys(taxBreakdown).length) taxTotal = field(fromMinor(taxMinor), 0.75, "sum of tax lines");
  let taxM = explicitTax ?? (Object.keys(taxBreakdown).length ? taxMinor : null);

  let total: RuleField<string | null> = none(null);
  let totalMinor: bigint | null = null;
  const totals = money.filter((m) => m.kind === "total");
  const near = (a: bigint, b: bigint) => (a > b ? a - b : b - a) <= BigInt(100);
  const hint = hints.amountMinor != null ? (hints.amountMinor < BigInt(0) ? -hints.amountMinor : hints.amountMinor) : null;
  if (hint !== null && hint > BigInt(0)) {
    const t = totals.find((m) => m.minor === hint);
    const o = t ? null : money.find((m) => m.minor === hint);
    if (t || o) {
      totalMinor = hint;
      total = field(fromMinor(hint), t ? 0.97 : 0.85, t ? "bank line (labelled total)" : "bank line");
    }
  }
  const words = amountInWords(text);
  if (totalMinor === null && words !== null) {
    const hit = money.find((m) => m.minor === words);
    if (hit) {
      totalMinor = words;
      total = field(fromMinor(words), hit.kind === "total" ? 0.95 : 0.9, hit.kind === "total" ? "labelled total + amount in words" : "amount in words");
    }
  }
  if (totalMinor === null && totals.length) {
    let best = totals[0];
    for (const m of totals) if (m.minor > best.minor) best = m;
    totalMinor = best.minor;
    total = field(fromMinor(best.minor), totals.length === 1 || totals.every((m) => m.minor <= best.minor) ? 0.85 : 0.7, "labelled total");
    if (hint !== null && hint > BigInt(0) && hint !== totalMinor) {
      const diff = totalMinor - hint;
      if (diff > BigInt(0) && tds && near(diff, BigInt(Math.round(Number(tds) * 100)))) notes.push("The bank amount is the total less TDS.");
    }
  }
  // columnar tables: figures under the labels in a "Totals" row (or the next lines of a summary box), kept only
  // when subtotal + tax then add up to a total read independently (labelled total, amount in words, bank line)
  if (colLabels.length && (subMinor === null || taxM === null)) {
    const indep = totalMinor ?? words;
    const got = readColumns(doc, colLabels.filter((l) => (l.kind === "sub" ? subMinor === null : taxM === null)));
    const sub = subMinor ?? got.sub?.minor ?? null;
    const taxSum = got.taxTotal?.minor ?? (got.taxes.length ? got.taxes.reduce((a, t) => a + t.minor, BigInt(0)) : null);
    const tax = taxM ?? taxSum;
    if (indep !== null && sub !== null && tax !== null && near(sub + tax, indep) && (got.sub || taxSum !== null)) {
      if (subMinor === null && got.sub) {
        subMinor = got.sub.minor;
        subtotal = field(fromMinor(subMinor), 0.75, `column '${got.sub.label}'`);
      }
      if (taxM === null && taxSum !== null) {
        for (const t of got.taxes) if (!(t.name in taxBreakdown)) taxBreakdown[t.name] = fromMinor(t.minor);
        taxM = taxSum;
        taxTotal = field(fromMinor(taxSum), 0.75, got.taxTotal ? `column '${got.taxTotal.label}'` : "sum of tax columns");
      }
      if (totalMinor === null) {
        totalMinor = indep;
        total = field(fromMinor(indep), 0.85, "amount in words; the table's columns add up to it");
      }
    }
  }
  if (totalMinor === null && subMinor !== null) {
    totalMinor = subMinor + (taxM ?? BigInt(0));
    total = field(fromMinor(totalMinor), 0.5, taxM !== null ? "subtotal + tax" : "subtotal");
  }
  if (totalMinor === null && words !== null) {
    totalMinor = words;
    total = field(fromMinor(words), 0.55, "amount in words (figures unreadable)");
  }
  if (totalMinor === null && money.length) {
    let best = money[0];
    for (const m of money) if (m.minor > best.minor) best = m;
    totalMinor = best.minor;
    total = field(fromMinor(best.minor), 0.3, "largest amount");
  }
  // arithmetic check: subtotal + tax ≈ total
  if (totalMinor !== null && subMinor !== null) {
    const expect = subMinor + (taxM ?? BigInt(0));
    if (near(expect, totalMinor) || (tds && near(expect - BigInt(Math.round(Number(tds) * 100)), totalMinor))) {
      total = field(total.value, Math.max(total.confidence, 0.95) + 0.02, `${total.source}; subtotal + tax adds up`);
      subtotal = field(subtotal.value, Math.max(subtotal.confidence, 0.9), subtotal.source);
      if (taxTotal.value) taxTotal = field(taxTotal.value, Math.max(taxTotal.confidence, 0.9), taxTotal.source);
    } else if (taxM !== null && totalMinor < expect) {
      notes.push("Subtotal + tax does not add up to the total.");
      total = field(total.value, total.confidence - 0.15, total.source);
    }
  }
  if (totalMinor !== null) {
    const tm = money.find((m) => m.minor === totalMinor && m.currency);
    if (tm && (!currency.value || currency.confidence < 0.9) && tm.currency) currency = field(tm.currency, Math.max(currency.confidence, 0.9), "symbol next to the total");
  }

  // ---- parties
  const regions = findRegions(doc);
  const taxIds = findTaxIds(doc);
  const siblings: SiblingMention[] = [];
  const mentions = findMentions(doc, owners, taxIds, notes, siblings);
  const ownerNameRes = owners.flatMap((o) => o.res.map((r) => r.re));
  /** where one of the owner's names sits in `s` (a name with an incompatible legal suffix is not the owner) */
  const ownerSpan = (s: string): { index: number; length: number } | null => {
    for (const re of ownerNameRes) {
      re.lastIndex = 0;
      for (let m = re.exec(s); m; m = re.exec(s)) {
        const sfx = m[1] ? canonSuffix(m[1]) : null;
        if (!sfx || owners.some((o) => !o.suffixes.length || o.suffixes.some((x) => compatible(x, sfx)))) return { index: m.index, length: m[0].length };
      }
    }
    return null;
  };
  const isOwnerText = (s: string) => !!ownerSpan(s) || owners.some((o) => o.ids.some((id) => normId(s).includes(id)));
  /** where a sibling of ours sits in `s`: one of our core names with a legal suffix none of our companies has */
  const siblingSpan = (s: string): { index: number; length: number } | null => {
    for (const re of ownerNameRes) {
      re.lastIndex = 0;
      for (let m = re.exec(s); m; m = re.exec(s)) {
        const sfx = m[1] ? canonSuffix(m[1]) : null;
        if (sfx && !owners.some((o) => !o.suffixes.length || o.suffixes.some((x) => compatible(x, sfx)))) return { index: m.index, length: m[0].length };
      }
    }
    return null;
  };
  /** ours, or a sibling of ours: never the counterparty */
  const oursOrSibling = (s: string) => isOwnerText(s) || !!siblingSpan(s);

  const firstBuyerLine = regions.filter((r) => r.role === "buyer").reduce((m, r) => Math.min(m, r.labelLine), Infinity);
  let headerEnd = Math.min(firstBuyerLine, 14);
  for (let i = 0; i < Math.min(doc.lines.length, headerEnd); i++)
    if (/^\s*(description|item|s\.?\s*no|particulars|#\s+item)\b/i.test(doc.lines[i])) headerEnd = i;

  type RoleEv = { role: "buyer" | "seller" | null; cert: number; why: string };
  const roleAt = (line: number, col: number): RoleEv => {
    for (const r of regions) if (inRegion(r, line, col)) return { role: r.role, cert: 1, why: `under '${r.label}'` };
    const ln = doc.lines[line];
    const before = ln.slice(0, col);
    if (PAYER_LINE.test(before)) return { role: "buyer", cert: 0.85, why: "payer line" };
    if (PAYEE_LINE.test(before)) return { role: "seller", cert: 0.8, why: "payee / beneficiary line" };
    if (/\bfor\s*$/i.test(before) || /authori[sz]ed\s+signat/i.test(doc.lines.slice(Math.max(0, line - 3), line + 4).join(" "))) return { role: "seller", cert: 0.6, why: "signature" };
    if (line < headerEnd) return { role: "seller", cert: 0.8, why: "document header" };
    return { role: null, cert: 0.3, why: "elsewhere" };
  };

  // the side a sibling of ours ("X LLP" when only "X LLC" is ours) is printed on: the counterparty is on the other side
  let siblingRole: "buyer" | "seller" | null = null;
  {
    let cert = 0;
    for (const sm of siblings) {
      const r = roleAt(sm.line, sm.col);
      if (r.role && r.cert > cert) [siblingRole, cert] = [r.role, r.cert];
    }
  }

  // evidence per (company, role)
  type Ev = { companyId: string | null; role: "buyer" | "seller" | null; score: number; why: string };
  const evs: Ev[] = mentions.map((m) => {
    const r = roleAt(m.line, m.col);
    return { companyId: m.companyId, role: r.role, score: m.strength * r.cert, why: `${m.how} ${r.why}` };
  });
  const byKey = new Map<string, Ev>();
  for (const e of evs) {
    const k = `${e.companyId}|${e.role}`;
    const have = byKey.get(k);
    if (!have || e.score > have.score) byKey.set(k, { ...e, score: Math.min(0.98, have ? Math.max(e.score, have.score) + 0.03 : e.score) });
    else have.score = Math.min(0.98, have.score + 0.03);
  }
  const ranked = [...byKey.values()].sort((a, b) => b.score - a.score);
  // a concrete company beats an ambiguous core-name mention
  let docCompany: string | null = null;
  let docCompanyConf = 0;
  let docCompanyWhy = "";
  const concrete = ranked.filter((e) => e.companyId);
  if (concrete.length) {
    docCompany = concrete[0].companyId;
    docCompanyConf = concrete[0].score;
    docCompanyWhy = concrete[0].why;
    const other = concrete.find((e) => e.companyId !== docCompany);
    if (other && other.score >= docCompanyConf - 0.1) {
      notes.push("The document names more than one of your companies.");
      docCompanyConf -= 0.25;
    }
  } else if (ranked.length) {
    // only an ambiguous bare name: let the bank account decide among the companies sharing it
    const ids = /\(([^)]*)\)/.exec(ranked[0].why)?.[1].split(",") ?? [];
    if (hints.companyId && ids.includes(hints.companyId)) {
      docCompany = hints.companyId;
      docCompanyConf = Math.min(0.7, ranked[0].score + 0.1);
      docCompanyWhy = "name without legal suffix + bank account";
    } else notes.push("The document names your company without a legal suffix and more than one of your companies share that name.");
  }

  // role of the owner side
  let docRole: "buyer" | "seller" | null = null;
  let docRoleConf = 0;
  {
    const sameCo = ranked.filter((e) => e.role && (e.companyId === docCompany || (!e.companyId && docCompany)));
    const buyer = sameCo.filter((e) => e.role === "buyer").reduce((m, e) => Math.max(m, e.score), 0);
    const seller = sameCo.filter((e) => e.role === "seller").reduce((m, e) => Math.max(m, e.score), 0);
    if (buyer || seller) {
      docRole = buyer >= seller ? "buyer" : "seller";
      docRoleConf = Math.abs(buyer - seller) < 0.15 ? Math.max(buyer, seller) - 0.3 : Math.max(buyer, seller);
      if (Math.abs(buyer - seller) < 0.15) notes.push("Your company appears both as issuer and as customer.");
    }
  }
  // payment proofs: inward remittance → we were paid (a sent invoice's money); outward transfer → we paid a bill
  let ppCounterparty: string | null = null;
  if (kind === "payment_proof") {
    const lineVal = (res: RegExp[]) => {
      for (const re of res)
        for (const ln of doc.lines) {
          const m = re.exec(ln);
          if (!m) continue;
          const v = ln.slice(m.index + m[0].length).replace(/^[\s:.-]+/, "").split(/ {2,}|\s,\s/)[0].trim();
          if (!v || !/[A-Za-z]{3}/.test(v) || oursOrSibling(v) || /^(name|address|account|bank)\b/i.test(v)) continue;
          // "To From": the column headers of a transfer card, not a name
          if (/^(to|from|beneficiary|remitter|payee|payer)(\s+(to|from|beneficiary|remitter|payee|payer))?$/i.test(v)) continue;
          return v.slice(0, 120);
        }
      return null;
    };
    const inward = /\b(inward\s+remittance|funds?\s+received|credited\s+to\s+your|remitter\s+name)\b/i.test(text);
    if (inward) {
      docRole = "seller";
      ppCounterparty = lineVal([/\bremitter(?:'s)?\s+name\b/i, /\bordering\s+customer\b/i, /\bsender(?:'s)?\s+name\b/i, /\bremitter\b(?!\s+(address|bank|country|account))/i]);
    } else {
      docRole = "buyer";
      ppCounterparty = lineVal([/\bbeneficiary(?:'s)?\s+name\b/i, /\bpayee\s+name\b/i, /\b(?:to|credit)\s+account\s+name\b/i, /\bbeneficiary\b(?!\s+(account|bank|ifsc|address|details))/i, /^\s*(?:paid\s+)?to\b(?=\s+[A-Za-z]{3})/i]);
    }
    // OCR of a two-column "To | From" card: "To From" then "VENDOR NAME OUR NAME" on one line
    for (let i = 0; i < Math.min(doc.lines.length - 1, 40); i++) {
      const h = /^\s*(to|from|beneficiary|remitter|payee|payer)\s+(to|from|beneficiary|remitter|payee|payer)\s*$/i.exec(doc.lines[i]);
      if (!h) continue;
      const next = doc.lines.slice(i + 1, i + 4).find((l) => l.trim());
      const own = next ? ownerSpan(next) : null;
      // the card may name a sibling of ours ("X LLP" when "X LLC" is ours): the other name is still the counterparty
      const om = own ?? (next ? siblingSpan(next) : null);
      if (!next || !om) break;
      const ownerFirst = !next.slice(0, om.index).trim();
      let end = om.index + om.length;
      while (end < next.length && /\S/.test(next[end])) end++; // "AcmeCo-Owner": the account nickname glued to our name
      const other = (next.slice(0, om.index) + "  " + next.slice(end)).trim().replace(/\s{2,}/g, " ");
      if (other && /[A-Za-z]{3}/.test(other)) ppCounterparty = other.slice(0, 120);
      if (own) docRole = /^(from|remitter|payer)$/i.test(ownerFirst ? h[1] : h[2]) ? "buyer" : "seller";
      break;
    }
    docRoleConf = docCompany ? Math.max(docRoleConf, 0.75) : 0.6;
  }
  const docDir = docRole === "buyer" ? "received" : docRole === "seller" ? "sent" : null;

  let companyId: RuleField<string | null> = none(null);
  if (docCompany && hints.companyId && docCompany !== hints.companyId && companies.some((c) => c.id === hints.companyId)) {
    const dn = companies.find((c) => c.id === docCompany)?.names[0] ?? docCompany;
    const hn = hintCompany?.names[0] ?? hints.companyId;
    notes.push(`CONFLICT: the document names ${dn}${docRole ? ` as the ${docRole}` : ""}, but the bank account belongs to ${hn}.`);
    companyId = field(docCompany, Math.min(docCompanyConf, 0.3), `document (${docCompanyWhy}) — conflicts with the bank account`);
  } else if (docCompany) {
    const agree = hints.companyId === docCompany && !docCompanyWhy.includes("bank account");
    companyId = field(docCompany, agree ? Math.max(docCompanyConf, 0.9) : docCompanyConf, agree ? `document (${docCompanyWhy}) + bank account` : `document (${docCompanyWhy})`);
  } else if (hints.companyId) companyId = field(hints.companyId, 0.55, "bank account");
  // the only company, unless the document names a sibling of it ("DL Minds LLP" when only the LLC is ours)
  else if (companies.length === 1 && !notes.some((x) => x.includes("only by its legal suffix"))) companyId = field(companies[0].id, 0.35, "only company");

  let direction: RuleField<"received" | "sent" | null> = none(null);
  if (docDir && hints.direction && docDir !== hints.direction) {
    notes.push(`CONFLICT: the document reads as ${docDir === "sent" ? "issued by" : "billed to"} your company, but the bank line suggests ${hints.direction === "sent" ? "money in (a sent invoice)" : "money out (a received bill)"}.`);
    direction = field(docDir, Math.min(docRoleConf, 0.3), "document — conflicts with the bank line");
  } else if (docDir) {
    const agree = hints.direction === docDir;
    direction = field(docDir, agree ? Math.max(docRoleConf, 0.9) : docRoleConf, agree ? "document + bank line" : "document");
  } else if (hints.direction) direction = field(hints.direction, 0.5, "bank line");
  if (companyId.source.includes("conflict") && direction.confidence > 0.4) direction = field(direction.value, 0.4, direction.source);

  // ---- counterparty
  const dir = direction.value;
  const sellerRegion = regions.find((r) => r.role === "seller" && nameFromLines(r.lines, oursOrSibling));
  const buyerRegion = regions.find((r) => r.role === "buyer" && nameFromLines(r.lines, oursOrSibling));
  // without a direction, a sibling's side decides: sibling billed → the issuer is the counterparty, and vice versa
  const sibSide = dir ? null : siblingRole;
  const headerIssuer = (): string | null => {
    let fallback: string | null = null;
    for (let i = 0; i < Math.min(doc.lines.length, headerEnd + 2); i++)
      for (const c of doc.cells[i]) {
        if (regions.some((r) => inRegion(r, i, c.start))) continue;
        const s = c.text.trim();
        if (TITLE_CELL.test(s) || isLabelish(s) || !/[A-Za-z]{3}/.test(s) || /@|https?:|www\./i.test(s)) continue;
        if ((s.match(/\d/g) ?? []).length > 3 || /^(page|date|invoice|bill|tax|original)/i.test(s)) continue;
        if (s.length > 60 || s.split(/\s+/).length > 8 || /[.?!]$/.test(s) && !/\b(ltd|inc|co|corp)\.$/i.test(s)) continue;
        if (/\b(certificate|advice|confirmation|statement|receipt|remittance|resume|curriculum|proposal)\b/i.test(s)) continue;
        if (oursOrSibling(s)) continue;
        if (/\b(ltd|limited|llc|llp|inc|pte|corp|gmbh|oü|private|pvt|company|co\.|s\.a\.|b\.v\.|plc|technologies|media|solutions|services)\b/i.test(s)) return s.slice(0, 120);
        fallback ??= s.slice(0, 120);
      }
    return fallback;
  };
  const payeeName = (): string | null => {
    for (let i = 0; i < doc.lines.length; i++) {
      const m = PAYEE_LINE.exec(doc.lines[i]);
      if (!m) continue;
      let v = doc.lines[i].slice(m.index + m[0].length).replace(/^[\s:.-]+/, "").split(/ {2,}/)[0];
      if (!v && doc.lines[i + 1]) v = doc.lines[i + 1].trim().split(/ {2,}/)[0];
      if (v && /[A-Za-z]{3}/.test(v) && !oursOrSibling(v) && !/^(name|bank|account|number|address)\b/i.test(v)) return v.slice(0, 120);
    }
    return null;
  };
  let counterpartyName: RuleField<string | null> = none(null);
  let cpRegion: Region | undefined;
  if (ppCounterparty) counterpartyName = field(ppCounterparty, 0.75, kind === "payment_proof" ? "payer / beneficiary line" : "");
  else if (dir === "received" || sibSide === "buyer" || (!dir && sibSide !== "seller" && buyerRegion === undefined)) {
    const fromSeller = sellerRegion ? nameFromLines(sellerRegion.lines, oursOrSibling) : null;
    const hdr = fromSeller ? null : headerIssuer();
    const pay = fromSeller || hdr ? null : payeeName();
    if (fromSeller) {
      counterpartyName = field(fromSeller, 0.8, `block '${sellerRegion!.label}'`);
      cpRegion = sellerRegion;
    } else if (hdr) counterpartyName = field(hdr, 0.7, "document header");
    else if (pay) counterpartyName = field(pay, 0.6, "payee line");
  } else {
    const n = buyerRegion ? nameFromLines(buyerRegion.lines, oursOrSibling) : null;
    if (n) {
      counterpartyName = field(n, 0.8, `block '${buyerRegion!.label}'`);
      cpRegion = buyerRegion;
    }
  }
  if (!counterpartyName.value && hints.vendor?.counterpartyName) counterpartyName = field(hints.vendor.counterpartyName, 0.6, "learned from sender");
  if (!counterpartyName.value && dir !== "sent" && hints.fromName && !oursOrSibling(hints.fromName)) counterpartyName = field(hints.fromName.slice(0, 120), 0.4, "sender");
  if (!counterpartyName.value) {
    const email = dir === "sent" ? hints.toEmails?.[0] : hints.fromEmail;
    const dom = email?.split("@")[1]?.split(".")[0];
    if (dom && !/^(gmail|yahoo|outlook|hotmail|icloud|zoho|zohomail|proton|protonmail)$/i.test(dom)) counterpartyName = field(dom, 0.25, dir === "sent" ? "recipient domain" : "sender domain");
  }
  if (hints.vendor?.counterpartyName && counterpartyName.value && counterpartyName.source !== "learned from sender") {
    const a = splitName(counterpartyName.value).core.join(""), b = splitName(hints.vendor.counterpartyName).core.join("");
    if (a && b && (a === b || a.includes(b) || b.includes(a))) counterpartyName = field(counterpartyName.value, Math.max(counterpartyName.confidence, 0.9), `${counterpartyName.source} + learned from sender`);
  }

  // counterparty tax id: a non-owner id in its block, else on its side of the document
  const isOwnerId = (id: string) => owners.some((o) => o.ids.some((oid) => idMatches(id, oid) > 0));
  // a sibling's ids (in its block, or on the line naming it) are not the counterparty's either
  const sibRegions = regions.filter((r) => siblings.some((sm) => inRegion(r, sm.line, sm.col)));
  const idCellStart = (h: TaxIdHit) => [...(doc.cells[h.line] ?? [])].reverse().find((c) => c.start <= h.col)?.start ?? h.col;
  const sibIds = taxIds.filter(
    (h) =>
      sibRegions.some((r) => inRegion(r, h.line, h.col)) ||
      // on the line naming the sibling, or a few lines under it in the same column (its block ran out before the id)
      siblings.some((sm) => (sm.line === h.line && h.col >= sm.col && h.col - sm.col <= 60) || (h.line > sm.line && h.line - sm.line <= 8 && Math.abs(idCellStart(h) - sm.col) <= 3)),
  );
  const isSiblingId = (id: string) => sibIds.some((x) => idMatches(id, x.id) > 0 || idMatches(x.id, id) > 0);
  const foreignIds = taxIds.filter((h) => !isOwnerId(h.id) && !isSiblingId(h.id));
  const rank = { gstin: 0, ein: 1, uen: 2, vat: 3, pan: 4 } as const;
  const pickId = (list: TaxIdHit[]) => [...list].sort((a, b) => rank[a.kind] - rank[b.kind])[0];
  let counterpartyTaxId: RuleField<string | null> = none(null);
  {
    const inBlock = cpRegion ? foreignIds.filter((h) => inRegion(cpRegion!, h.line, h.col)) : [];
    const cpRole = dir === "received" ? "seller" : dir === "sent" ? "buyer" : sibSide === "buyer" ? "seller" : sibSide === "seller" ? "buyer" : null;
    // an id outside every block but in the column under our own name (a "Bill to | From" card whose block ended) is ours
    const cellStart = (h: TaxIdHit) => [...(doc.cells[h.line] ?? [])].reverse().find((c) => c.start <= h.col)?.start ?? h.col;
    // (only an indented column: text at the left margin is the page's main flow, e.g. the issuer's footer EIN)
    const underOwner = (h: TaxIdHit) => mentions.some((m) => m.how !== "similar name" && m.col >= 8 && h.line > m.line && h.line - m.line <= 15 && Math.abs(cellStart(h) - m.col) <= 3);
    const onSide = foreignIds.filter((h) => {
      const r = roleAt(h.line, h.col).role;
      return cpRole ? r === cpRole || (r === null && !underOwner(h)) : true;
    });
    const p = pickId(inBlock) ?? pickId(onSide);
    if (p) counterpartyTaxId = field(p.id, inBlock.length ? 0.85 : 0.65, `${p.kind.toUpperCase()} ${inBlock.length ? "in the party block" : "on the counterparty's side"}`);
    else if (hints.vendor?.counterpartyTaxId) counterpartyTaxId = field(hints.vendor.counterpartyTaxId, 0.5, "learned from sender");
  }

  // counterparty email
  let counterpartyEmail: string | null = null;
  {
    const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
    const ownerCores = owners.flatMap((o) => o.cores);
    const ownerish = (e: string) => {
      const d = e.split("@")[1].toLowerCase().replace(/[^a-z0-9.]/g, "");
      return ownerCores.some((c) => d.split(".")[0] === c) || (hints.toEmails ?? []).some((t) => dir !== "sent" && t.toLowerCase() === e.toLowerCase());
    };
    const blockEmails = cpRegion ? (cpRegion.lines.join(" ").match(EMAIL) ?? []) : [];
    const all = text.match(EMAIL) ?? [];
    counterpartyEmail = blockEmails.find((e) => !ownerish(e)) ?? all.find((e) => !ownerish(e)) ?? null;
    if (!counterpartyEmail && dir === "received" && hints.fromEmail && !ownerish(hints.fromEmail)) counterpartyEmail = hints.fromEmail;
    if (!counterpartyEmail && dir === "sent" && hints.toEmails?.[0]) counterpartyEmail = hints.toEmails[0];
  }

  // ---- description: first line item under a "Description / Item" header
  let description: string | null = null;
  for (let i = 0; i < doc.lines.length && !description; i++) {
    const hdr =
      doc.cells[i].find((c) => /^(item\s*(?:&|and)?\s*description|description(?:\s+of\s+\w+)?|particulars)$/i.test(c.text)) ??
      doc.cells[i].find((c) => /^(item\s*name.*|item|services?|activity|product)$/i.test(c.text));
    if (!hdr || !/\b(qty|quantity|amount|rate|price|total|hsn|unit)\b/i.test(doc.lines[i])) continue;
    for (let j = i + 1; j < Math.min(doc.lines.length, i + 6); j++) {
      const c = doc.cells[j].find((x) => x.end > hdr.start - 2 && x.start < hdr.start + Math.max(hdr.text.length, 30) && /[A-Za-z]{3}/.test(x.text));
      if (c && !/^(sac|rate|%|amount)\b/i.test(c.text)) {
        description = c.text.replace(/^\d{1,3}\s+/, "").slice(0, 200);
        break;
      }
    }
  }

  // ---- kind finishing
  if (kind === "unknown" && !titled && invoiceNumber.value && totals.length && isInvoiceLike(text)) kind = "invoice";
  if (kind === "invoice" && !titled && !invoiceNumber.value && !totals.length) kind = "unknown";
  let isInvoice = kind === "invoice" || kind === "tax_invoice";
  if (kind === "receipt") isInvoice = direction.value !== "sent" && (!!invoiceNumber.value || direction.value === "received");
  if (kind === "proforma") notes.push("Proforma invoice: not a final invoice.");
  if (kind === "quote") notes.push("Quotation / estimate: not an invoice.");
  if (kind === "payment_proof") notes.push("Payment confirmation (bank transfer / remittance advice), not an invoice.");
  if (kind === "statement") notes.push("Bank statement: not an invoice.");

  // ---- overall: the weakest of the fields that matter, number and date weigh less
  const dirCo = Math.min(companyId.confidence, direction.confidence);
  let overall = Math.min(total.confidence, dirCo, 0.4 + 0.6 * invoiceNumber.confidence, 0.4 + 0.6 * issueDate.confidence);
  if (!isInvoice) overall = Math.min(overall, 0.5);
  overall = Math.max(0, Math.min(1, Math.round(overall * 100) / 100));

  return {
    kind,
    isInvoice,
    companyId,
    direction,
    invoiceNumber,
    issueDate,
    dueDate,
    currency,
    subtotal,
    taxTotal,
    total,
    taxBreakdown,
    tds,
    counterpartyName,
    counterpartyTaxId,
    counterpartyEmail,
    description,
    overall,
    notes,
  };
}
