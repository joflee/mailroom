"use client";

import { useEffect, useRef } from "react";

/**
 * Sandboxed iframe (no scripts). allow-same-origin only so the parent can read its height.
 * It always grows to the full height of the mail, so the page scrolls, never a little box inside it.
 * (The frame often finishes loading before React hydrates, so a plain onLoad is not enough.)
 */
export function EmailFrame({ doc }: { doc: string }) {
  const ref = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let ro: ResizeObserver | null = null;
    let raf = 0;
    const fit = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const body = el.contentDocument?.body;
        if (!body) return;
        // body height, not the document's: the document is never shorter than the frame, so it could not shrink
        const h = Math.ceil(Math.max(body.scrollHeight, body.getBoundingClientRect().height));
        if (h > 0) el.style.height = `${h + 2}px`;
      });
    };
    const attach = () => {
      const d = el.contentDocument;
      if (!d?.body) return;
      fit();
      ro?.disconnect();
      ro = new ResizeObserver(fit);
      ro.observe(d.body);
      d.querySelectorAll("img").forEach((img) => img.addEventListener("load", fit));
    };
    if (el.contentDocument?.readyState === "complete" && el.contentDocument.body?.childNodes.length) attach();
    el.addEventListener("load", attach);
    window.addEventListener("resize", fit);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      el.removeEventListener("load", attach);
      window.removeEventListener("resize", fit);
    };
  }, [doc]);

  return (
    <iframe
      ref={ref}
      title="E-mail content"
      srcDoc={doc}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      className="block min-h-40 w-full bg-white"
    />
  );
}
