import "server-only";
import DOMPurify from "isomorphic-dompurify";

/**
 * Turns untrusted e-mail HTML into a self-contained document for a sandboxed iframe.
 * - DOMPurify strips scripts, event handlers, forms, iframes, etc.
 * - A CSP inside the document blocks every remote load. Remote images are allowed
 *   only when the user taps "Show images" (CSP img-src https:).
 * The iframe itself is rendered with sandbox (no scripts), so even a sanitizer bug can't run JS.
 */
export function emailDocument(html: string, opts: { allowImages: boolean }) {
  const clean = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: false,
    FORBID_TAGS: ["form", "input", "button", "textarea", "select", "iframe", "object", "embed", "link", "meta", "base"],
    FORBID_ATTR: ["srcset"],
    ADD_ATTR: ["target"],
  });
  const imgSrc = opts.allowImages ? "data: cid: https: http:" : "data: cid:";
  // Blocked remote images would show a broken-image icon; hide them instead.
  const hideRemote = opts.allowImages ? "" : 'img[src^="http"]{display:none!important}';
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:">
<base target="_blank">
<style>body{margin:0;padding:12px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1c1c1a;background:#fff;word-wrap:break-word}img{max-width:100%;height:auto}table{max-width:100%}${hideRemote}</style>
</head><body>${clean}</body></html>`;
}

export function hasRemoteImages(html: string) {
  return /<img[^>]+src=["']?https?:/i.test(html) || /url\(\s*["']?https?:/i.test(html);
}
