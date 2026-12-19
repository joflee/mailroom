"use client";

import { useRef, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, Undo2, X } from "lucide-react";
import { selectionCount, toggleSelect, useIsSelected, useSelectionCount } from "./selection";

/**
 * Tiny client stores so actions feel instant (Spark-style): a row disappears the moment you
 * press Done / Snooze, the server catches up in the background, and a toast offers Undo.
 */

// ---- rows hidden before the server confirms ----
const hidden = new Set<string>();
const hiddenListeners = new Set<() => void>();
let hiddenVersion = 0;
const emitHidden = () => {
  hiddenVersion++;
  hiddenListeners.forEach((l) => l());
};
export function hideThread(id: string) {
  hidden.add(id);
  emitHidden();
}
export function showThread(id: string) {
  hidden.delete(id);
  emitHidden();
}
const subscribeHidden = (l: () => void) => {
  hiddenListeners.add(l);
  return () => hiddenListeners.delete(l);
};
export function useThreadHidden(id: string) {
  useSyncExternalStore(subscribeHidden, () => hiddenVersion, () => 0);
  return hidden.has(id);
}

/**
 * Wraps a list row; renders nothing once the row's thread was acted on.
 * Multi-select: tick the round box over the avatar (hover on desktop), or long-press a row on the phone;
 * while anything is ticked, a tap ticks instead of opening.
 */
export function RowShell({ threadId, href, children }: { threadId: string; href: string; children: ReactNode }) {
  const gone = useThreadHidden(threadId);
  const isSel = useIsSelected(threadId);
  const count = useSelectionCount();
  const press = useRef<{ t: ReturnType<typeof setTimeout> | null; fired: boolean; x: number; y: number }>({ t: null, fired: false, x: 0, y: 0 });
  const router = useRouter();
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefetched = useRef(false);
  // Gmail-style: load the mail while the pointer is on its way (hover / finger down), so opening is instant
  const prefetch = () => {
    if (prefetched.current) return;
    prefetched.current = true;
    router.prefetch(href);
    setTimeout(() => (prefetched.current = false), 25_000); // the router keeps it ~30 s; fetch again after that
  };
  if (gone) return null;
  const cancel = () => {
    if (press.current.t) clearTimeout(press.current.t);
    press.current.t = null;
  };
  return (
    <li
      data-row={threadId}
      data-href={href}
      data-selected={isSel || undefined}
      className="group/sel relative"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") hover.current = setTimeout(prefetch, 60);
      }}
      onPointerLeave={() => hover.current && clearTimeout(hover.current)}
      onPointerDown={(e) => {
        prefetch();
        if (e.pointerType !== "touch") return;
        press.current = { t: null, fired: false, x: e.clientX, y: e.clientY };
        press.current.t = setTimeout(() => {
          press.current.fired = true;
          navigator.vibrate?.(15);
          toggleSelect(threadId);
        }, 450);
      }}
      onPointerMove={(e) => {
        if (Math.abs(e.clientX - press.current.x) + Math.abs(e.clientY - press.current.y) > 10) cancel();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => press.current.fired && e.preventDefault()}
      onClickCapture={(e) => {
        if (press.current.fired) {
          press.current.fired = false;
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        // selection mode: a tap on the row ticks it (buttons inside keep working)
        if (selectionCount() > 0 && !(e.target as HTMLElement).closest("button:not([data-select]), [role=menu]")) {
          e.preventDefault();
          e.stopPropagation();
          toggleSelect(threadId);
        }
      }}
    >
      {/* desktop: a small box in the left gutter (the photo stays); phone: a ticked row shows a check instead of the photo */}
      <button
        type="button"
        data-select=""
        aria-label={isSel ? "Unselect" : "Select"}
        aria-pressed={isSel}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleSelect(threadId);
        }}
        className={`absolute z-10 items-center justify-center transition ${
          isSel
            ? "flex border-accent bg-accent-fill text-accent-fg"
            : `border-faint/60 bg-surface text-transparent hover:border-accent ${count ? "md:flex" : "md:group-hover/sel:flex"} hidden`
        } top-3 left-3 size-10 rounded-full border-2 md:top-1/2 md:left-1 md:size-[18px] md:-translate-y-1/2 md:rounded-[5px] md:border-[1.5px]`}
      >
        <Check className="size-5 md:size-3" strokeWidth={3} />
      </button>
      <div className={`${isSel ? "rounded-xl bg-selected" : ""} ${count ? "md:[&_[data-unread-dot]]:invisible" : "md:group-hover/sel:[&_[data-unread-dot]]:invisible"}`}>{children}</div>
    </li>
  );
}

// ---- toasts ----
type Toast = { id: number; text: string; undo?: () => void; tone?: "error"; action?: { label: string; run: () => void } };
let toasts: Toast[] = [];
const toastListeners = new Set<() => void>();
const emitToasts = () => toastListeners.forEach((l) => l());
let seq = 0;
export function toast(text: string, opts: { undo?: () => void; tone?: "error"; ms?: number; action?: { label: string; run: () => void } } = {}) {
  const t: Toast = { id: ++seq, text, undo: opts.undo, tone: opts.tone, action: opts.action };
  toasts = [...toasts.slice(-2), t];
  emitToasts();
  setTimeout(() => dismiss(t.id), opts.ms ?? (opts.undo || opts.action ? 8000 : 3500));
}
function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emitToasts();
}
const subscribeToasts = (l: () => void) => {
  toastListeners.add(l);
  return () => toastListeners.delete(l);
};
const EMPTY: Toast[] = [];

export function Toaster() {
  const list = useSyncExternalStore(subscribeToasts, () => toasts, () => EMPTY);
  if (!list.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+76px)] z-50 flex flex-col items-center gap-2 px-4 md:bottom-6" aria-live="polite">
      {list.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`pointer-events-auto flex w-full max-w-sm animate-[toast-in_160ms_ease-out] items-center gap-2 rounded-xl px-3 py-2 text-sm shadow-soft ${t.tone === "error" ? "bg-danger-fill text-white" : "bg-fg text-surface"}`}
        >
          <span className="flex-1">{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="inline-flex min-h-9 items-center rounded-lg px-2.5 font-semibold whitespace-nowrap text-accent-soft hover:bg-white/10"
              onClick={() => {
                t.action?.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          {t.undo && (
            <button
              type="button"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 font-semibold hover:bg-white/10"
              onClick={() => {
                t.undo?.();
                dismiss(t.id);
              }}
            >
              <Undo2 className="size-4" /> Undo
            </button>
          )}
          <button type="button" aria-label="Close" className="inline-flex size-9 items-center justify-center rounded-lg opacity-70 hover:bg-white/10" onClick={() => dismiss(t.id)}>
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
