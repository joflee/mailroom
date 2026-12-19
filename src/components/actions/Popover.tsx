"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * Small menu on the platform Popover API (no library): light-dismiss, Esc to close, top layer.
 * Positioned next to its trigger, flipped to stay on screen.
 */
export function Popover({
  trigger,
  label,
  children,
  triggerClass = "icon-btn",
  align = "end",
}: {
  trigger: ReactNode;
  label: string;
  children: (close: () => void) => ReactNode;
  triggerClass?: string;
  align?: "start" | "end";
}) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = pop.current;
    if (!el) return;
    const onToggle = (e: Event) => setOpen((e as ToggleEvent).newState === "open");
    el.addEventListener("toggle", onToggle);
    return () => el.removeEventListener("toggle", onToggle);
  }, []);

  useEffect(() => {
    if (!open || !btn.current || !pop.current) return;
    const r = btn.current.getBoundingClientRect();
    const p = pop.current;
    const w = p.offsetWidth;
    const h = p.offsetHeight;
    let left = align === "end" ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, innerWidth - w - 8));
    let top = r.bottom + 6;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
    p.style.left = `${left}px`;
    p.style.top = `${top}px`;
  }, [open, align]);

  const close = () => (document.getElementById(id) as HTMLElement | null)?.hidePopover();

  return (
    <>
      <button
        ref={btn}
        type="button"
        popoverTarget={id}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={triggerClass}
        onClick={(e) => e.stopPropagation()}
      >
        {trigger}
      </button>
      <div ref={pop} id={id} popover="auto" role="menu" aria-label={label} className="menu fixed inset-auto" onClick={(e) => e.stopPropagation()}>
        {open && children(close)}
      </div>
    </>
  );
}
