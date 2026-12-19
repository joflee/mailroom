// Invoice finder: a PDF's text layer. poppler's `pdftotext -layout` first (keeps columns and reads glyphs pdf.js drops:
// "Business" read as "Bu ine "), unpdf (pdf.js) when poppler isn't installed or fails on the file.
// No "server-only": the worker imports this through finder/index.ts. The file is untrusted: it is only read as text,
// passed to poppler as a temp file path (never through a shell).
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const MAX_PDF_PAGES = 60;
/** text scanned for amounts: a grand total on the last page of a long document must still be found */
export const MAX_SCAN_CHARS = 2_000_000;
const POPPLER_TIMEOUT_MS = 30_000;
const POPPLER_MAX_BUFFER = 20 * 1024 * 1024;

export type PdfTextMethod = "pdftotext" | "unpdf";
export type PdfText = { text: string; pages: number; method: PdfTextMethod };

/** runs a poppler tool (no shell); rejects with the spawn error (code "ENOENT" when poppler isn't installed) */
export function runTool(cmd: string, args: string[], opts: { timeoutMs?: number; maxBuffer?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: opts.timeoutMs ?? POPPLER_TIMEOUT_MS, maxBuffer: opts.maxBuffer ?? POPPLER_MAX_BUFFER, encoding: "utf8", windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });
}

/** writes the bytes to a uniquely named temp file, runs `fn` on its path, always deletes it */
export async function withTempFile<T>(buf: Buffer, ext: string, fn: (file: string) => Promise<T>): Promise<T> {
  const file = path.join(os.tmpdir(), `mailroom-${process.pid}-${randomUUID()}${ext}`);
  await writeFile(file, buf, { mode: 0o600 });
  try {
    return await fn(file);
  } finally {
    await rm(file, { force: true }).catch(() => {});
  }
}

/** poppler missing (spawn ENOENT): remembered so the fallback doesn't re-spawn for every file */
let popplerMissing = false;
const isEnoent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";
/** poppler was killed for taking too long (not a missing binary, a bad file or too much output) */
const isTimeout = (e: unknown) => {
  const x = e as { killed?: boolean; signal?: string | null; code?: unknown };
  return !!x && x.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && (x.killed === true || x.signal === "SIGTERM" || x.signal === "SIGKILL");
};
/** pdf.js runs on the main thread: a document it takes longer than this over is given up (checked between pages) */
const UNPDF_TIMEOUT_MS = 30_000;
export class PdfTimeoutError extends Error {}

async function pdfinfoPages(file: string): Promise<number | null> {
  try {
    const out = await runTool("pdfinfo", [file], { timeoutMs: 10_000, maxBuffer: 1024 * 1024 });
    const m = /^Pages:\s+(\d+)/m.exec(out);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

async function popplerText(buf: Buffer): Promise<PdfText | null> {
  if (popplerMissing) return null;
  try {
    return await withTempFile(buf, ".pdf", async (file) => {
      const out = await runTool("pdftotext", ["-layout", "-enc", "UTF-8", "-l", String(MAX_PDF_PAGES), file, "-"]);
      const pages = (await pdfinfoPages(file)) ?? Math.max(1, out.split("\f").filter((p) => p.trim()).length);
      // form feed = page break
      const text = out.replace(/\f/g, "\n\n").slice(0, MAX_SCAN_CHARS);
      return { text, pages, method: "pdftotext" as const };
    });
  } catch (e) {
    if (isEnoent(e)) popplerMissing = true;
    // a file poppler choked on for 30 s would block the event loop in pdf.js: give up on it
    if (isTimeout(e)) throw new PdfTimeoutError("Reading the PDF took too long");
    return null; // encrypted / broken: unpdf gets a try (and reports the error if it fails too)
  }
}

/**
 * PDF text layer with pdf.js, page by page (at most 60 pages, stops once the scan limit is reached). The document is
 * always destroyed: unpdf only frees documents it opened itself, and the worker reads thousands of PDFs per harvest.
 */
export async function unpdfText(buf: Buffer): Promise<PdfText> {
  const started = Date.now();
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  try {
    const pages: string[] = [];
    let size = 0;
    const last = Math.min(pdf.numPages, MAX_PDF_PAGES);
    for (let n = 1; n <= last && size < MAX_SCAN_CHARS; n++) {
      if (Date.now() - started > UNPDF_TIMEOUT_MS) throw new PdfTimeoutError("Reading the PDF took too long");
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const t = content.items.map((it) => ("str" in it && it.str != null ? it.str + (it.hasEOL ? "\n" : "") : "")).join("");
      page.cleanup();
      pages.push(t);
      size += t.length;
    }
    return { text: pages.join("\n\n").slice(0, MAX_SCAN_CHARS), pages: pdf.numPages, method: "unpdf" };
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
}

/** The PDF's text layer (≤ 60 pages, ≤ 2M chars): pdftotext -layout, else unpdf (not after poppler timed out). Throws when neither can read it. */
export async function pdfToText(buf: Buffer): Promise<PdfText> {
  return (await popplerText(buf)) ?? (await unpdfText(buf));
}

/** page count without reading text (pdfinfo, else pdf.js) */
export async function pdfPageCount(buf: Buffer): Promise<number | null> {
  if (!popplerMissing) {
    const n = await withTempFile(buf, ".pdf", pdfinfoPages).catch(() => null);
    if (n != null) return n;
  }
  try {
    const { getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    try {
      return pdf.numPages;
    } finally {
      await pdf.loadingTask.destroy().catch(() => {});
    }
  } catch {
    return null;
  }
}
