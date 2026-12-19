import "server-only";

export const MAX_KNOWLEDGE_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_KNOWLEDGE_CHARS = 200_000; // per file
export const PROMPT_KNOWLEDGE_CHARS = 120_000; // per company, sent to the AI (~30k tokens)

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json)$/i;

function htmlToText(html: string) {
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

export class ExtractError extends Error {}

/** Plain text from an uploaded document so the AI can read it. */
export async function extractText(name: string, mime: string, data: Buffer): Promise<string> {
  let text: string;
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) {
    const { extractText: pdfText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(data));
    text = (await pdfText(pdf, { mergePages: true })).text;
  } else if (/\.docx$/i.test(name) || mime.includes("wordprocessingml")) {
    const mammoth = await import("mammoth");
    text = (await mammoth.extractRawText({ buffer: data })).value;
  } else if (/\.html?$/i.test(name) || mime === "text/html") {
    text = htmlToText(data.toString("utf8"));
  } else if (TEXT_EXT.test(name) || mime.startsWith("text/")) {
    text = data.toString("utf8");
  } else if (/\.(xlsx?|xls)$/i.test(name)) {
    throw new ExtractError("Excel files can't be read yet. Save the sheet as CSV or PDF and upload that.");
  } else {
    throw new ExtractError("Upload a PDF, Word (.docx), text, Markdown or CSV file.");
  }
  text = text.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new ExtractError("No text found in this file. If it's a scanned PDF, upload a text version.");
  return text.slice(0, MAX_KNOWLEDGE_CHARS);
}
