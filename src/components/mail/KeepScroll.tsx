"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Scroll positions of the list pane, per list (filters). Survives opening mails, not page reloads. */
const memory = new Map<string, number>();

/**
 * The list column of the split view. Opening a mail renders a new page, so the column is rebuilt:
 * put it back where it was, then make sure the open mail's row is on screen.
 */
export function KeepScroll({ id, className, children, nav = true }: { id: string; className?: string; children: ReactNode; /** false: not the column that next / previous mail moves through */ nav?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const saved = memory.get(id);
    if (saved !== undefined) el.scrollTop = saved;
    const open = el.querySelector<HTMLElement>('[aria-current="true"]');
    if (open?.checkVisibility?.() ?? open?.offsetParent) {
      const box = el.getBoundingClientRect();
      const r = open!.getBoundingClientRect();
      // only within this column (scrollIntoView could also move the page)
      if (r.top < box.top) el.scrollTop -= box.top - r.top + 8;
      else if (r.bottom > box.bottom) el.scrollTop += r.bottom - box.bottom + 8;
    }
    const save = () => memory.set(id, el.scrollTop);
    el.addEventListener("scroll", save, { passive: true });
    return () => el.removeEventListener("scroll", save);
  }, [id]);
  return (
    <div ref={ref} className={className} data-split-list={nav ? "" : undefined}>
      {children}
    </div>
  );
}
