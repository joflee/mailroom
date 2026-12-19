import type { Cell } from "./types";

/** Day-first (India, UK) or month-first (US) for ambiguous numeric dates like 03/04/2024. */
export type DateOrder = "dmy" | "mdy";

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");
const year = (y: string) => (y.length === 2 ? (Number(y) < 70 ? 2000 : 1900) + Number(y) : Number(y));

function iso(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // 31/02
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Excel serial day number → ISO (1900 date system; serials 30000–80000 = 1982–2119). */
export function excelSerialToIso(n: number): string | null {
  if (!Number.isFinite(n) || n < 30000 || n > 80000) return null;
  const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86_400_000);
  return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

const NUMERIC = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})\b/;

/** The two leading numbers of an ambiguous numeric date ("03/04/2024" → [3, 4]), else null. */
function numericParts(s: string): [number, number] | null {
  const m = NUMERIC.exec(s.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Strict reading of a numeric date in one order (no fallback), as a day number for comparing. */
function strictDay(s: string, order: DateOrder): number | null {
  const m = NUMERIC.exec(s.trim());
  if (!m) return null;
  const [a, b, y] = [Number(m[1]), Number(m[2]), year(m[3])];
  const d = order === "mdy" ? iso(y, a, b) : iso(y, b, a);
  return d ? Date.parse(`${d}T00:00:00Z`) / 86_400_000 : null;
}

/** Statements are sorted: does this reading give dates in order (either direction), and over how many days? */
function fit(values: string[], order: DateOrder): { sorted: boolean; span: number } | null {
  const days = values.map((v) => strictDay(v, order));
  if (days.length < 2 || days.some((d) => d === null)) return null;
  const ds = days as number[];
  const up = ds.every((d, i) => i === 0 || d >= ds[i - 1]);
  const down = ds.every((d, i) => i === 0 || d <= ds[i - 1]);
  return { sorted: up || down, span: Math.max(...ds) - Math.min(...ds) };
}

/**
 * Decides DD/MM vs MM/DD from every value in the column: a first part above 12 means day-first, a second part
 * above 12 means month-first. When every value fits both (an early-month or weekly export), the reading that keeps
 * the rows in date order over the shorter span wins; then the bank (Wise is always day-first) and the company's
 * country; the account currency (USD → US style) is the last resort.
 */
export function detectDateOrder(values: Cell[], currency: string, hint: { bankName?: string | null; country?: string | null } = {}): DateOrder {
  let dmy = 0;
  let mdy = 0;
  const numeric: string[] = [];
  for (const v of values) {
    if (typeof v !== "string") continue;
    const p = numericParts(v);
    if (!p) continue;
    numeric.push(v);
    if (p[0] > 12) dmy++;
    if (p[1] > 12) mdy++;
  }
  if (dmy && !mdy) return "dmy";
  if (mdy && !dmy) return "mdy";
  const d = fit(numeric, "dmy");
  const m = fit(numeric, "mdy");
  if (d && m) {
    if (d.sorted !== m.sorted) return d.sorted ? "dmy" : "mdy";
    if (d.span !== m.span) return d.span < m.span ? "dmy" : "mdy";
  }
  if (/\b(wise|transferwise)\b/i.test(hint.bankName ?? "")) return "dmy";
  const country = (hint.country ?? "").toUpperCase();
  if (country === "US") return "mdy";
  if (country === "IN") return "dmy";
  return currency.toUpperCase() === "USD" ? "mdy" : "dmy";
}

/**
 * Bank date cell → "YYYY-MM-DD". Handles DD/MM/YYYY, DD/MM/YY, DD-MM-YYYY, DD.MM.YYYY, DD-MMM-YYYY, DD MMM YYYY,
 * MMM DD, YYYY, YYYY-MM-DD (with or without a time), MM/DD/YYYY (order = "mdy"), Excel serials and Date cells.
 */
export function parseDate(cell: Cell, order: DateOrder = "dmy"): string | null {
  if (cell == null) return null;
  if (cell instanceof Date) {
    if (Number.isNaN(cell.getTime())) return null;
    // exceljs builds dates in UTC from the sheet's serial
    return iso(cell.getUTCFullYear(), cell.getUTCMonth() + 1, cell.getUTCDate());
  }
  if (typeof cell === "number") return excelSerialToIso(cell);
  const s = cell.replace(/ /g, " ").trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) return excelSerialToIso(Number(s));

  let m = /^(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})(?:$|[\sT])/.exec(s);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));

  m = NUMERIC.exec(s);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), year(m[3])];
    // the column-wide order decides; a value that only works the other way round is still read
    return order === "mdy" ? iso(y, a, b) ?? iso(y, b, a) : iso(y, b, a) ?? iso(y, a, b);
  }

  // 01-Apr-2024, 01 Apr 24, 1-April-2024, 01/APR/2024
  m = /^(\d{1,2})[\s/.\-]+([a-z]{3,9})\.?[\s/.\-,]+(\d{2}|\d{4})\b/i.exec(s);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase().slice(0, m[2].toLowerCase().startsWith("sept") ? 4 : 3)];
    return mon ? iso(year(m[3]), mon, Number(m[1])) : null;
  }
  // Apr 01, 2024 / April 1 2024
  m = /^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/i.exec(s);
  if (m) {
    const mon = MONTHS[m[1].toLowerCase().slice(0, 3)];
    return mon ? iso(Number(m[3]), mon, Number(m[2])) : null;
  }
  return null;
}
