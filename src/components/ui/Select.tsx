"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, ChevronDown } from "lucide-react";

export type SelectOption = {
  value: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
};
export type SelectGroup = { group: string; options: SelectOption[] };

/**
 * Branded drop-down (replaces the browser's native <select>): app colours, check mark, keyboard
 * (↑ ↓ Home End Enter Esc, type a letter to jump), works inside forms through a hidden input.
 */
export function Select({
  options,
  value,
  defaultValue,
  onChange,
  name,
  id,
  className = "input",
  disabled = false,
  autoSubmit = false,
  placeholder = "Choose…",
  "aria-label": ariaLabel,
  leading,
  menuWidth,
}: {
  options: (SelectOption | SelectGroup)[];
  value?: string;
  defaultValue?: string;
  onChange?: (v: string) => void;
  name?: string;
  id?: string;
  className?: string;
  disabled?: boolean;
  /** submit the surrounding form as soon as a choice is made */
  autoSubmit?: boolean;
  placeholder?: string;
  "aria-label"?: string;
  leading?: ReactNode;
  menuWidth?: number;
}) {
  const listId = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const hidden = useRef<HTMLInputElement>(null);
  const [inner, setInner] = useState(defaultValue ?? "");
  const current = value ?? inner;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const typed = useRef({ s: "", t: 0 });

  const flat = useMemo(
    () => options.flatMap((o) => ("group" in o ? o.options : [o])),
    [options],
  );
  const selected = flat.find((o) => o.value === current);

  useEffect(() => {
    const el = pop.current;
    if (!el) return;
    const onToggle = (e: Event) => {
      const isOpen = (e as ToggleEvent).newState === "open";
      setOpen(isOpen);
      if (!isOpen) btn.current?.focus({ preventScroll: true });
    };
    el.addEventListener("toggle", onToggle);
    return () => el.removeEventListener("toggle", onToggle);
  }, []);

  // place next to the button, flip up when there is no room, keep on screen
  useEffect(() => {
    if (!open || !btn.current || !pop.current) return;
    const r = btn.current.getBoundingClientRect();
    const p = pop.current;
    p.style.minWidth = `${Math.max(r.width, menuWidth ?? 180)}px`;
    p.style.maxWidth = `${Math.min(innerWidth - 16, Math.max(r.width, 360))}px`;
    const w = p.offsetWidth;
    const below = innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const maxH = Math.min(320, Math.max(below, above));
    p.style.maxHeight = `${maxH}px`;
    const h = Math.min(p.scrollHeight, maxH);
    const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    const top = below >= h || below >= above ? r.bottom + 6 : r.top - h - 6;
    p.style.left = `${left}px`;
    p.style.top = `${Math.max(8, top)}px`;
    const i = flat.findIndex((o) => o.value === current);
    setActive(i);
    requestAnimationFrame(() =>
      p
        .querySelector<HTMLElement>(`[data-i="${i}"]`)
        ?.scrollIntoView({ block: "nearest" }),
    );
    p.focus({ preventScroll: true });
  }, [open, flat, current, menuWidth]);

  function choose(v: string) {
    if (value === undefined) setInner(v);
    if (hidden.current) hidden.current.value = v;
    onChange?.(v);
    pop.current?.hidePopover();
    if (autoSubmit) setTimeout(() => hidden.current?.form?.requestSubmit(), 0);
  }

  function move(to: number) {
    const n = Math.max(0, Math.min(flat.length - 1, to));
    setActive(n);
    pop.current
      ?.querySelector<HTMLElement>(`[data-i="${n}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }

  function onListKey(e: React.KeyboardEvent) {
    const go = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (e.key === "ArrowDown") go(() => move(active + 1));
    else if (e.key === "ArrowUp") go(() => move(active - 1));
    else if (e.key === "Home") go(() => move(0));
    else if (e.key === "End") go(() => move(flat.length - 1));
    else if ((e.key === "Enter" || e.key === " ") && flat[active])
      go(() => choose(flat[active].value));
    else if (e.key === "Tab") pop.current?.hidePopover();
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      const now = e.timeStamp;
      typed.current = {
        s:
          (now - typed.current.t < 700 ? typed.current.s : "") +
          e.key.toLowerCase(),
        t: now,
      };
      const i = flat.findIndex((o) =>
        o.label.toLowerCase().startsWith(typed.current.s),
      );
      if (i >= 0) move(i);
    }
  }

  let idx = -1;
  const renderOpt = (o: SelectOption) => {
    idx++;
    const i = idx;
    const isSel = o.value === current;
    return (
      <div
        key={o.value}
        role="option"
        id={`${listId}-${i}`}
        data-i={i}
        aria-selected={isSel}
        onClick={() => choose(o.value)}
        onMouseMove={() => active !== i && setActive(i)}
        className={`flex min-h-10 cursor-pointer items-center gap-2.5 rounded-xl px-3 text-[0.875rem] ${i === active ? "bg-surface-2" : ""} ${isSel ? "font-semibold text-accent" : ""}`}
      >
        {o.icon}
        <span className="min-w-0 flex-1 truncate">{o.label}</span>
        {o.hint && (
          <span className="shrink-0 text-xs font-normal text-faint">
            {o.hint}
          </span>
        )}
        <Check
          className={`size-4 shrink-0 ${isSel ? "opacity-100" : "opacity-0"}`}
        />
      </div>
    );
  };

  return (
    <>
      {name && (
        <input
          ref={hidden}
          type="hidden"
          name={name}
          value={current}
          readOnly
        />
      )}
      <button
        ref={btn}
        id={id}
        type="button"
        disabled={disabled}
        popoverTarget={listId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            pop.current?.showPopover();
          }
        }}
        onClick={(e) => e.stopPropagation()}
        className={`${className} flex items-center gap-2 text-left disabled:opacity-50`}
      >
        {leading}
        <span
          className={`min-w-0 flex-1 truncate ${selected ? "" : "text-faint"}`}
        >
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown
          className={`size-4 shrink-0 text-faint transition ${open ? "rotate-180" : ""}`}
        />
      </button>
      <div
        ref={pop}
        id={listId}
        popover="auto"
        role="listbox"
        tabIndex={-1}
        aria-label={ariaLabel}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        onKeyDown={onListKey}
        onClick={(e) => e.stopPropagation()}
        className="menu fixed inset-auto overflow-y-auto overscroll-contain outline-none"
      >
        {/* always rendered (hidden until opened) so the list is never empty, even before the page is fully interactive */}
        {options.map((o) =>
          "group" in o ? (
            <div key={o.group} role="group" aria-label={o.group}>
              <div className="px-3 pt-2 pb-1 text-[0.6875rem] font-semibold tracking-wider text-faint uppercase">
                {o.group}
              </div>
              {o.options.map(renderOpt)}
            </div>
          ) : (
            renderOpt(o)
          ),
        )}
      </div>
    </>
  );
}
