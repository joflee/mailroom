// Invoice finder: local OCR (Tesseract, no network, no AI) for image attachments and PDFs without a text layer
// (scanned invoices, bank transfer confirmations). PDFs are rendered with poppler's pdftoppm, images normalised with
// sharp. ONE Tesseract worker per process, lazily started, used by one job at a time, stopped after 5 min idle.
// No "server-only": the worker imports this through finder/index.ts. Files are untrusted: only pixels are read.
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Worker as TesseractWorker } from "tesseract.js";
import { runTool, withTempFile } from "./pdftext";

export const OCR_MAX_PAGES = 3;
const DOC_TIMEOUT_MS = 60_000;
const IDLE_MS = 5 * 60_000;
const MAX_SIDE = 2400;
const MIN_SIDE = 200;
const MIN_AREA = 150_000;

export type OcrResult = { text: string; confidence: number; pages: number };
export class OcrUnavailableError extends Error {}
/** no page was read before the doc's time ran out (a busy queue, a hung page): worth another try later */
export class OcrTimeoutError extends Error {}

// ---------- the shared worker ----------

function modulePath(...parts: string[]): string | null {
  for (const base of [process.cwd(), path.resolve(process.cwd(), "..")]) {
    const p = path.join(base, "node_modules", ...parts);
    if (existsSync(p)) return p;
  }
  return null;
}

let workerP: Promise<TesseractWorker> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let chain: Promise<unknown> = Promise.resolve();

async function startWorker(): Promise<TesseractWorker> {
  const langPath = modulePath("@tesseract.js-data", "eng", "4.0.0_best_int");
  const workerPath = modulePath("tesseract.js", "src", "worker-script", "node", "index.js");
  if (!langPath || !workerPath) throw new OcrUnavailableError("OCR is not installed (tesseract.js / @tesseract.js-data/eng)");
  // kept out of the Next bundle: tesseract.js spawns worker_threads from its own files
  const { createWorker } = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "tesseract.js")) as typeof import("tesseract.js");
  const w = await createWorker("eng", 1, {
    langPath,
    workerPath,
    gzip: true,
    cacheMethod: "none",
    // without a handler tesseract.js throws inside its message listener (an uncaught exception)
    errorHandler: (e: unknown) => console.error("[ocr] tesseract error", String(e).slice(0, 300)),
  });
  // a crashed worker thread must not take the process down
  (w as unknown as { worker?: { on?: (ev: string, fn: (e: unknown) => void) => void } }).worker?.on?.("error", (e) => {
    console.error("[ocr] worker thread error", String(e).slice(0, 300));
    workerP = null;
  });
  return w;
}

function getWorker(): Promise<TesseractWorker> {
  if (!workerP) {
    workerP = startWorker();
    workerP.catch(() => (workerP = null));
  }
  return workerP;
}

async function stopWorker() {
  const p = workerP;
  workerP = null;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (p) await p.then((w) => w.terminate()).catch(() => {});
}

/** runs `fn` when no other OCR job is running; (re)arms the idle stop afterwards */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(() => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    return fn();
  });
  chain = run
    .catch(() => {})
    .finally(() => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => void stopWorker(), IDLE_MS);
      idleTimer.unref?.();
    });
  return run;
}

/** stops the shared worker now (scripts call this so the process can exit) */
export async function shutdownOcr(): Promise<void> {
  await chain.catch(() => {});
  await stopWorker();
}

// ---------- money glyph fix ----------

const INDIAN_CONTEXT = /\b(INR|Rupees?|HDFC|ICICI|SBI|Axis|Kotak|NEFT|IMPS|RTGS|UPI)\b|₹/i;
const AMOUNT = String.raw`(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2}(?![\d.,]*\d)`;
const GROUPED_AMOUNT = String.raw`\d{1,3}(?:,\d{2,3})+\.\d{2}(?![\d.,]*\d)`;

/**
 * Tesseract's eng model has no "₹": it reads it as "%", "?", "Z", "¥" or "2". Only in a document about Indian money, and
 * only right before an amount with 2 decimals: "%17,700.00" / "? 17,700.00" / "Z17,700.00" / "¥23,600.00" → "₹…";
 * "2 17,700.00" (a lone 2 + space + grouped amount) → "₹ 17,700.00". A glued "217,700.00" is left alone (ambiguous).
 */
export function fixOcrMoney(text: string): string {
  if (!INDIAN_CONTEXT.test(text)) return text;
  return text
    .replace(new RegExp(String.raw`(^|[^\w%?¥.,])[%?Z¥](\s?)(?=${AMOUNT})`, "gm"), "$1₹$2")
    .replace(new RegExp(String.raw`(^|[\s:(])2 (?=${GROUPED_AMOUNT})`, "gm"), "$1₹ ");
}

// ---------- rendering + recognition ----------

class Deadline {
  private end: number;
  constructor(ms = DOC_TIMEOUT_MS) {
    this.end = Date.now() + ms;
  }
  left() {
    return this.end - Date.now();
  }
}

async function normalise(img: Buffer): Promise<Buffer | null> {
  const sharp = (await import("sharp")).default;
  try {
    const meta = await sharp(img, { limitInputPixels: 60_000_000 }).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    // logos, signature icons, tracking pixels: nothing worth reading
    if (Math.min(w, h) < MIN_SIDE || w * h < MIN_AREA) return null;
    return await sharp(img, { limitInputPixels: 60_000_000 })
      .rotate() // EXIF orientation (phone photos)
      .grayscale()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    return null; // undecodable (heic without libheif, broken file)
  }
}

/**
 * Recognises each image in turn within the doc's deadline, which starts when the doc's turn in the serial queue comes
 * (not while it waits behind other jobs). A timeout stops the worker and keeps the pages read so far; none read →
 * OcrTimeoutError (retryable).
 */
async function recognize(images: Buffer[]): Promise<OcrResult> {
  return serial(async () => {
    const dl = new Deadline();
    const w = await getWorker();
    let timedOut = false;
    const texts: string[] = [];
    let confSum = 0;
    let weight = 0;
    for (const img of images) {
      const left = dl.left();
      if (left <= 0) {
        timedOut = true;
        break;
      }
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), left)));
      const r = await Promise.race([w.recognize(img), timeout]).finally(() => clearTimeout(timer));
      if (!r) {
        await stopWorker(); // the hung job dies with its worker; the next doc starts a fresh one
        timedOut = true;
        break;
      }
      const t = r.data.text ?? "";
      const chars = t.replace(/\s/g, "").length;
      texts.push(t);
      confSum += (r.data.confidence ?? 0) * Math.max(1, chars);
      weight += Math.max(1, chars);
    }
    if (timedOut && !texts.length) throw new OcrTimeoutError(`OCR ran out of time (${Math.round(DOC_TIMEOUT_MS / 1000)} s)`);
    const text = fixOcrMoney(texts.join("\n\n"));
    return { text, confidence: weight ? Math.round((confSum / weight) * 10) / 10 : 0, pages: texts.length };
  });
}

/** OCR of image files (png / jpg / jpeg / webp…); heic and undecodable images are skipped */
export async function ocrImages(images: Buffer[]): Promise<OcrResult> {
  const norm: Buffer[] = [];
  for (const img of images.slice(0, OCR_MAX_PAGES)) {
    const n = await normalise(img);
    if (n) norm.push(n);
  }
  if (!norm.length) return { text: "", confidence: 0, pages: 0 };
  return recognize(norm);
}

/**
 * OCR of the first `maxPages` (≤ 3) pages of a PDF, rendered by pdftoppm with the long side scaled to MAX_SIDE pixels
 * (a fixed dpi would make a huge page — 200 in, or UserUnit-scaled — a multi-GB bitmap before anything can reject it).
 */
export async function ocrPdf(buf: Buffer, maxPages = OCR_MAX_PAGES): Promise<OcrResult> {
  const render = new Deadline(); // rendering only: recognition gets its own deadline once its turn comes
  const last = Math.max(1, Math.min(maxPages, OCR_MAX_PAGES));
  const dir = await mkdtemp(path.join(os.tmpdir(), "mailroom-ocr-"));
  try {
    const images = await withTempFile(buf, ".pdf", async (file) => {
      try {
        await runTool("pdftoppm", ["-scale-to", String(MAX_SIDE), "-png", "-f", "1", "-l", String(last), file, path.join(dir, "p")], {
          timeoutMs: Math.max(1000, render.left()),
          maxBuffer: 1024 * 1024,
        });
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "ENOENT") throw new OcrUnavailableError("pdftoppm (poppler-utils) is not installed");
        throw e;
      }
      const names = (await readdir(dir)).filter((f) => f.endsWith(".png")).sort();
      return Promise.all(names.slice(0, last).map((f) => readFile(path.join(dir, f))));
    });
    return await ocrImages(images);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
