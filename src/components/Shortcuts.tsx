"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Keyboard, X } from "lucide-react";
import { moveToTrash } from "./actions/ThreadActions";
import { toggleSelect } from "./actions/selection";
import { focusInList, neighborHref } from "./mail/splitNav";

const KEYS: [string, string][] = [
  ["j / k", "Next / previous conversation (opens it in the split view)"],
  ["Enter or o", "Open it"],
  ["#", "Delete (to Trash)"],
  ["x", "Select / unselect"],
  ["r", "Reply"],
  ["u or Esc", "Back to the list"],
  ["c", "New mail"],
  ["/", "Search"],
  ["g then i", "Go to Inbox"],
  ["⌃⌘S", "Show / hide the sidebar (Ctrl+Alt+S on Windows)"],
  ["?", "Show these shortcuts"],
];

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

/** Spark / Superhuman-style keyboard shortcuts (desktop). Rows carry data-row / data-href. */
export function Shortcuts() {
  const router = useRouter();
  const [help, setHelp] = useState(false);
  // a new page starts with no keyboard selection (so Enter never opens a row you can't see)
  const route = `${usePathname()}?${useSearchParams()}`;

  useEffect(() => {
    let sel = -1;
    let helpOpen = help;
    let gPressed = 0;
    // only rows you can see (a closed bundle hides its mails) — bundles themselves are stops too
    const rows = () => [...document.querySelectorAll<HTMLElement>("[data-row]")].filter((r) => r.checkVisibility?.() ?? r.offsetParent !== null);
    const mark = (list: HTMLElement[]) => {
      list.forEach((r, i) => r.toggleAttribute("data-kbd", i === sel));
      list[sel]?.scrollIntoView({ block: "nearest" });
      const href = list[sel]?.dataset.href;
      if (href) router.prefetch(href); // Enter opens instantly
    };
    const current = () => document.querySelector<HTMLElement>("[data-current-thread]");

    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      const k = e.key;
      if (k === "?") {
        helpOpen = !helpOpen;
        setHelp(helpOpen);
        return;
      }
      if (k === "Escape") {
        if (helpOpen) {
          helpOpen = false;
          setHelp(false);
          return;
        }
        const cur = current();
        if (cur?.dataset.back && !document.querySelector("[role=menu]:popover-open")) router.push(cur.dataset.back);
        return;
      }
      if (k === "g") {
        gPressed = Date.now();
        return;
      }
      if (k === "i" && Date.now() - gPressed < 1000) {
        router.push("/");
        return;
      }
      if (k === "c") {
        e.preventDefault();
        router.push("/compose");
        return;
      }
      if (k === "/") {
        e.preventDefault();
        router.push("/search");
        return;
      }
      const cur = current();
      if (cur) {
        // split view: j / k (and ↑ / ↓ while the list column has focus) open the next / previous mail
        const step = k === "j" || (k === "ArrowDown" && focusInList()) ? 1 : k === "k" || (k === "ArrowUp" && focusInList()) ? -1 : 0;
        if (step) {
          const href = neighborHref(cur.dataset.currentThread!, step);
          if (href) {
            e.preventDefault();
            router.push(href);
          }
          return;
        }
        // inside an open mail
        if (k === "#") moveToTrash(router, cur.dataset.currentThread!, cur.dataset.back);
        else if (k === "u") router.push(cur.dataset.back ?? "/");
        else if (k === "r") {
          e.preventDefault();
          const box = document.getElementById("reply");
          box?.scrollIntoView({ behavior: "smooth", block: "start" });
          const area = box?.querySelector<HTMLElement>("textarea");
          if (area) setTimeout(() => area.focus(), 250);
          else {
            // AI off: open the editor first, then put the cursor in it
            box?.querySelector<HTMLButtonElement>("button")?.click();
            setTimeout(() => box?.querySelector<HTMLElement>("textarea[aria-label='Reply text'], textarea")?.focus(), 900);
          }
        }
        return;
      }
      const list = rows();
      if (!list.length) return;
      if (k === "j" || k === "ArrowDown") {
        if (k === "ArrowDown" && sel < 0) return; // leave normal scrolling alone until j was used
        e.preventDefault();
        sel = Math.min(list.length - 1, sel + 1);
        mark(list);
      } else if (k === "k" || k === "ArrowUp") {
        if (sel < 0) return;
        e.preventDefault();
        sel = Math.max(0, sel - 1);
        mark(list);
      } else if ((k === "Enter" || k === "o") && sel >= 0 && list[sel]) {
        e.preventDefault();
        const r = list[sel];
        if (r.dataset.href) router.push(r.dataset.href);
        else r.click(); // a bundle header: open / close it
      } else if (k === "x" && sel >= 0 && list[sel] && !("bundle" in list[sel].dataset)) {
        toggleSelect(list[sel].dataset.row!);
      } else if (k === "#" && sel >= 0 && list[sel] && !("bundle" in list[sel].dataset)) {
        moveToTrash(router, list[sel].dataset.row!);
        sel = Math.min(sel, list.length - 2);
        setTimeout(() => mark(rows()), 30);
      }
    };
    document.addEventListener("keydown", onKey);
    document.querySelectorAll("[data-kbd]").forEach((r) => r.removeAttribute("data-kbd"));
    return () => document.removeEventListener("keydown", onKey);
  }, [router, route, help]);

  if (!help) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => setHelp(false)}>
      <div role="dialog" aria-label="Keyboard shortcuts" className="w-full max-w-sm rounded-2xl bg-surface p-5 shadow-soft" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center gap-2">
          <Keyboard className="size-5 text-accent" />
          <h2 className="flex-1 text-base font-semibold">Keyboard shortcuts</h2>
          <button className="icon-btn" aria-label="Close" onClick={() => setHelp(false)}>
            <X className="size-4" />
          </button>
        </div>
        <dl className="space-y-1.5 text-sm">
          {KEYS.map(([key, what]) => (
            <div key={key} className="flex items-center gap-3">
              <dt className="w-24 shrink-0">
                <kbd className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{key}</kbd>
              </dt>
              <dd className="text-muted">{what}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
