"use client";

import { useEffect, useRef } from "react";
import DOMPurify from "dompurify";
import { Bold, Code2, Heading2, Italic, Link2, List, ListOrdered, Quote, RemoveFormatting, Type, Underline } from "lucide-react";

export type BodyFormat = "plain" | "rich" | "html";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** HTML pasted, typed in HTML mode or reopened from a draft goes into the live editor: no scripts, handlers or forms */
const safeHtml = (html: string) => DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "iframe", "object", "embed", "base", "meta", "link"] });
/** plain text → simple HTML (paragraphs and line breaks) */
export const textToHtml = (t: string) =>
  t
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
/** HTML → readable plain text (the text part of the mail, and what the AI / rules read) */
export function htmlToPlain(html: string) {
  if (typeof document === "undefined") return html;
  // an inert document: nothing in the HTML (img onerror, scripts) runs while it is read
  const d = new DOMParser().parseFromString("", "text/html").body;
  // paragraphs and headings keep a blank line between them; lines, list items and rows a single break
  d.innerHTML = html.replace(/<(\/p|\/h\d|\/blockquote|\/ul|\/ol)\b[^>]*>/gi, (m) => `${m}\n\n`).replace(/<(br|\/div|\/li|\/tr)\b[^>]*>/gi, (m) => `${m}\n`);
  d.querySelectorAll("li").forEach((li) => li.prepend("• "));
  d.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") ?? "";
    if (href && !href.startsWith("mailto:") && a.textContent !== href) a.append(` (${href})`);
  });
  d.querySelectorAll("style,script,head,title").forEach((n) => n.remove());
  return (d.textContent ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function FormatSwitch({ value, onChange }: { value: BodyFormat; onChange: (f: BodyFormat) => void }) {
  const opts: [BodyFormat, string, typeof Type][] = [
    ["plain", "Plain", Type],
    ["rich", "Formatted", Bold],
    ["html", "HTML", Code2],
  ];
  return (
    <div role="radiogroup" aria-label="Mail format" className="inline-flex rounded-[9px] bg-fill p-0.5 text-[0.75rem]">
      {opts.map(([k, l, Icon]) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={value === k}
          onClick={() => onChange(k)}
          className={`inline-flex h-8 items-center gap-1 rounded-md px-2.5 font-medium ${value === k ? "bg-surface text-fg shadow-[0_1px_3px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.04)]" : "text-muted hover:text-fg"}`}
        >
          <Icon className="size-3.5" /> {l}
        </button>
      ))}
    </div>
  );
}

/** Formatted editor (bold, lists, links, headings) — what you see is what the customer gets. */
export function RichArea({ html, onChange }: { html: string; onChange: (html: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef(html);
  // only push outside changes (AI rewrite, mode switch) into the editor, never while typing
  useEffect(() => {
    if (ref.current && html !== last.current) {
      ref.current.innerHTML = safeHtml(html);
      last.current = html;
    }
  }, [html]);
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = safeHtml(html);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cmd = (c: string, v?: string) => {
    ref.current?.focus();
    document.execCommand(c, false, v);
    emit();
  };
  const emit = () => {
    const h = ref.current?.innerHTML ?? "";
    last.current = h;
    onChange(h);
  };
  const b = "inline-flex size-8 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg";

  return (
    <div>
      <div role="toolbar" aria-label="Formatting" className="sticky top-0 z-[1] flex flex-wrap gap-0.5 border-b border-line bg-surface py-1">
        <button type="button" className={b} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("bold")} aria-label="Bold" title="Bold (⌘B)">
          <Bold className="size-4" />
        </button>
        <button type="button" className={b} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("italic")} aria-label="Italic" title="Italic (⌘I)">
          <Italic className="size-4" />
        </button>
        <button type="button" className={b} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("underline")} aria-label="Underline" title="Underline (⌘U)">
          <Underline className="size-4" />
        </button>
        <span className="mx-1 w-px self-stretch bg-line" />
        <button type="button" className={b} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("formatBlock", "<h2>")} aria-label="Heading" title="Heading">
          <Heading2 className="size-4" />
        </button>
        <button type="button" className={b} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("insertUnorderedList")} aria-label="Bullet list" title="Bullet list">
          <List className="size-4" />
        </button>
        <button type="button" className={b} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("insertOrderedList")} aria-label="Numbered list" title="Numbered list">
          <ListOrdered className="size-4" />
        </button>
        <button type="button" className={b} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("formatBlock", "<blockquote>")} aria-label="Quote" title="Quote">
          <Quote className="size-4" />
        </button>
        <button
          type="button"
          className={b}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const url = window.prompt?.("Link address (https://…)", "https://");
            if (url && /^(https?:|mailto:|tel:)/i.test(url)) cmd("createLink", url);
          }}
          aria-label="Link"
          title="Link"
        >
          <Link2 className="size-4" />
        </button>
        <button type="button" className={b} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("removeFormat")} aria-label="Clear formatting" title="Clear formatting">
          <RemoveFormatting className="size-4" />
        </button>
      </div>
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Message"
        onInput={emit}
        onBlur={emit}
        className="rich-body block min-h-72 w-full px-1 py-3 text-[0.9375rem] leading-relaxed outline-none empty:before:text-faint empty:before:content-['Write_your_message…']"
      />
    </div>
  );
}

/** HTML code + live preview (scripts never run: sandboxed frame). */
export function HtmlArea({ html, onChange }: { html: string; onChange: (html: string) => void }) {
  return (
    <div className="grid gap-3 py-3 lg:grid-cols-2">
      <textarea
        value={html}
        onChange={(e) => onChange(e.target.value)}
        aria-label="HTML code"
        spellCheck={false}
        placeholder="<h1>Product update</h1><p>Paste or write HTML here…</p>"
        className="input min-h-72 resize-y font-mono text-[0.7812rem] leading-relaxed"
      />
      <div className="overflow-hidden rounded-xl border border-line bg-white">
        <div className="border-b border-line bg-surface-2 px-3 py-1.5 text-[0.6875rem] font-semibold tracking-wider text-faint uppercase">Preview</div>
        <iframe title="Preview" sandbox="" srcDoc={`<!doctype html><meta charset="utf-8"><style>body{margin:12px;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#1c1c1a}img{max-width:100%}</style>${html}`} className="h-72 w-full lg:h-full lg:min-h-72" />
      </div>
    </div>
  );
}
