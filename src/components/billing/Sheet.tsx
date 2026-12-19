"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

/** Modal sheet on <dialog>: slides up from the bottom on phones, centred card on bigger screens. Content mounts only while open. */
export function Sheet({ trigger, triggerClass = "btn", triggerLabel, title, children }: { trigger: ReactNode; triggerClass?: string; triggerLabel?: string; title: string; children: (close: () => void) => ReactNode }) {
  const dlg = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  return (
    <>
      <button type="button" className={triggerClass} aria-label={triggerLabel} title={triggerLabel} onClick={() => setOpen(true)}>
        {trigger}
      </button>
      <dialog
        ref={dlg}
        aria-label={title}
        onClose={close}
        className="m-0 mt-auto max-h-[92dvh] w-full max-w-none overflow-y-auto rounded-t-3xl border border-line bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/40 sm:m-auto sm:w-[min(560px,calc(100vw-24px))] sm:rounded-2xl"
        onClick={(e) => {
          if (e.target === dlg.current) close();
        }}
      >
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-surface px-4 py-2">
          <h2 className="flex-1 text-base font-semibold">{title}</h2>
          <button type="button" className="icon-btn" onClick={close} aria-label="Close">
            <X className="size-5" />
          </button>
        </div>
        <div className="p-4 pb-[calc(env(safe-area-inset-bottom,0px)+16px)]">{open && children(close)}</div>
      </dialog>
    </>
  );
}
