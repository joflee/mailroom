import type { Cell } from "./types";

/** Bytes → text: UTF-8 (BOM stripped) or UTF-16 (Excel's "Unicode text" export). */
export function decodeText(buf: Uint8Array): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2));
  return new TextDecoder("utf-8").decode(buf).replace(/^﻿/, "");
}

/** Splits one line on `delim`, honouring "quoted, fields" and "" escapes. Multi-line quoted cells are joined by the caller. */
function splitLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"' && !cur.trim()) { q = true; cur = ""; }
    else if (c === delim) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * Picks the delimiter that splits the most lines into the same (>1) number of fields.
 * Bank exports have account-info preambles and summary footers, so we look at the mode, not the first line.
 */
export function detectDelimiter(lines: string[]): string {
  let best = ",";
  let bestScore = -1;
  for (const d of [",", "\t", ";", "|"]) {
    const counts = new Map<number, number>();
    for (const l of lines.slice(0, 200)) {
      const n = splitLine(l, d).length;
      if (n > 1) counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    let score = 0;
    for (const [n, c] of counts) score = Math.max(score, c * 10 + n);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

/**
 * Does `text` end inside a quoted field? Same rule as splitLine: a quote opens a field only at its start (after a
 * delimiter or line start, spaces ignored), "" is an escaped quote. A stray quote mid-field ('12" PIPES') is text.
 */
function endsInQuote(text: string): boolean {
  let q = false;
  let start = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') i++;
        else { q = false; start = false; }
      }
    } else if (c === '"' && start) q = true;
    else if (c === "," || c === "\t" || c === ";" || c === "|" || c === "\n") start = true;
    else if (c !== " ") start = false;
  }
  return q;
}

const MAX_JOIN = 6; // a quoted narration spans a few lines at most; beyond that the quote was a typo

/** CSV / TSV / semicolon text → rows of trimmed cells (empty cells become null). */
export function parseDelimited(text: string): Cell[][] {
  const raw = text.replace(/\r\n?/g, "\n").split("\n");
  // re-join lines that end inside an open quote (narrations with line breaks)
  const lines: string[] = [];
  let pending: string[] = [];
  for (const l of raw) {
    pending.push(l);
    if (endsInQuote(pending.join("\n"))) {
      if (pending.length < MAX_JOIN) continue;
      lines.push(...pending); // never closed: keep the lines as they are
    } else lines.push(pending.join("\n"));
    pending = [];
  }
  lines.push(...pending);
  const delim = detectDelimiter(lines.filter((l) => l.trim()));
  return lines.map((l) => splitLine(l, delim).map((c) => {
    const t = c.replace(/\s+/g, " ").trim();
    return t ? t : null;
  }));
}

const decodeEntities = (s: string) =>
  s.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

/** Several Indian banks' ".xls" downloads are really HTML tables; read their rows. */
export function parseHtmlTable(html: string): Cell[][] {
  const rows: Cell[][] = [];
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = (tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) ?? []).map((td) => {
      const t = decodeEntities(td.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
      return t ? t : null;
    });
    if (cells.length) rows.push(cells);
  }
  return rows;
}
