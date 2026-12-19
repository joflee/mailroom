import DOMPurify from "isomorphic-dompurify";

// Used by sendDraft, which also runs in the worker (plain Node), so no "server-only" here.
/**
 * HTML the owner wrote in the composer (formatted text or pasted HTML code), cleaned before sending:
 * no scripts, forms, iframes or event handlers; tables, inline styles, links and https images stay.
 */
export function cleanOutgoingHtml(html: string) {
  return DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: false,
    FORBID_TAGS: ["script", "form", "input", "button", "textarea", "select", "iframe", "object", "embed", "link", "meta", "base", "frame", "frameset"],
    FORBID_ATTR: ["srcset"],
    ADD_ATTR: ["target"],
    // DOMPurify tests EVERY attribute value against this, not only links. The old pattern (schemes only) deleted
    // width / height / border / cellpadding / align, so signature logos and tables lost the attributes Outlook relies on.
    // Now: the same schemes as before, or any value that is not a scheme (170, 0, left, #fff). javascript: / data: stay out.
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid):|#|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  }).slice(0, 500_000);
}
