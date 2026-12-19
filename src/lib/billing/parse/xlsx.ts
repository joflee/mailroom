import type { Cell } from "./types";

type CellValue = unknown;

/** exceljs cell value → plain value (rich text, formulas, hyperlinks, errors unwrapped). */
function plain(v: CellValue): Cell {
  if (v == null) return null;
  if (typeof v === "string") return v.replace(/\s+/g, " ").trim() || null;
  if (typeof v === "number" || v instanceof Date) return v;
  if (typeof v === "boolean") return String(v);
  if (typeof v === "object") {
    const o = v as { richText?: { text: string }[]; result?: CellValue; text?: CellValue; error?: string };
    if (o.richText) return plain(o.richText.map((r) => r.text).join(""));
    if ("result" in o) return plain(o.result);
    if ("text" in o) return plain(o.text);
    if (o.error) return null;
  }
  return null;
}

/** The workbook would unpack to more than we're willing to hold in memory; the message is for the owner. */
export class XlsxTooLargeError extends Error {}

const MAX_UNZIPPED = 60 * 1024 * 1024; // real statements unpack to a few MB; 15 MB of zip can hide gigabytes
const MAX_ROWS = 100_000;

/**
 * Sums the uncompressed sizes in the zip's central directory before anything is inflated
 * (exceljs loads the whole workbook into memory, so a zip bomb would take the process down).
 */
function checkUnzippedSize(buf: Uint8Array) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return; // not a zip we understand: exceljs will refuse it
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new XlsxTooLargeError("This Excel file is too large to read. Download a shorter period, or save it as CSV.");
  let total = 0;
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const size = v.getUint32(p + 24, true);
    total += size;
    if (size === 0xffffffff || total > MAX_UNZIPPED) throw new XlsxTooLargeError("This Excel file is too large to read. Download a shorter period, or save it as CSV.");
    p += 46 + v.getUint16(p + 28, true) + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
}

/**
 * Reads every worksheet of an .xlsx file and returns the one with the most filled rows
 * (banks sometimes add a cover/summary sheet). Legacy .xls (OLE) is rejected by the caller.
 */
export async function readXlsx(buf: Uint8Array): Promise<Cell[][]> {
  checkUnzippedSize(buf);
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  // exceljs' own Buffer type is an ArrayBuffer-ish interface; a Node Buffer works at runtime
  await wb.xlsx.load(Buffer.from(buf) as unknown as Parameters<typeof wb.xlsx.load>[0]);
  let best: Cell[][] = [];
  let seen = 0;
  wb.eachSheet((ws) => {
    const rows: Cell[][] = [];
    ws.eachRow({ includeEmpty: true }, (row) => {
      if (++seen > MAX_ROWS) throw new XlsxTooLargeError("This Excel file has too many rows (over 100,000). Download a shorter period.");
      const vals = row.values as CellValue[]; // 1-based, index 0 unused
      const cells: Cell[] = [];
      for (let i = 1; i < vals.length; i++) cells.push(plain(vals[i]));
      rows.push(cells);
    });
    const filled = rows.filter((r) => r.filter((c) => c != null).length >= 3).length;
    const bestFilled = best.filter((r) => r.filter((c) => c != null).length >= 3).length;
    if (filled > bestFilled) best = rows;
  });
  return best;
}
