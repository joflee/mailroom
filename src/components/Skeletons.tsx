/** Placeholders shaped like the real screens, so navigation shows something at once and nothing jumps. */
const Bar = ({ className }: { className: string }) => <div className={`animate-pulse rounded-md bg-surface-2 ${className}`} />;

export function ListSkeleton() {
  return (
    <div className="px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] md:px-5 md:pt-3" aria-busy="true" aria-label="Loading">
      <Bar className="mb-2 h-7 w-40" />
      <Bar className="mb-6 h-4 w-72 max-w-full" />
      <div className="space-y-1">
        {Array.from({ length: 9 }, (_, i) => (
          <div key={i} className="flex items-start gap-3 rounded-xl px-3 py-3 md:items-center md:py-3">
            <Bar className="size-9 shrink-0 rounded-full md:size-6" />
            {/* phone rows are three lines, desktop rows one line — same height as the real list */}
            <div className="min-w-0 flex-1 space-y-2 md:hidden">
              <div className="flex gap-2">
                <Bar className="h-4 w-32" />
                <Bar className="ml-auto h-3 w-12" />
              </div>
              <Bar className="h-3.5 w-4/5" />
              <Bar className="h-3 w-3/5" />
            </div>
            <div className="hidden min-w-0 flex-1 items-center gap-6 md:flex">
              <Bar className="h-4 w-40" />
              <Bar className="h-4 flex-1" />
              <Bar className="h-3 w-12" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function MailSkeleton() {
  return (
    <div className="mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] md:px-8 md:pt-3.5" aria-busy="true" aria-label="Loading">
      <div className="mb-5 flex gap-2">
        {Array.from({ length: 6 }, (_, i) => (
          <Bar key={i} className="size-10 rounded-xl" />
        ))}
      </div>
      <Bar className="mb-4 h-7 w-3/4" />
      <div className="mb-6 flex items-center gap-3">
        <Bar className="size-11 rounded-full" />
        <div className="flex-1 space-y-2">
          <Bar className="h-4 w-48" />
          <Bar className="h-3 w-32" />
        </div>
      </div>
      <div className="space-y-2.5">
        {["w-full", "w-11/12", "w-full", "w-4/5", "w-2/3"].map((w, i) => (
          <Bar key={i} className={`h-3.5 ${w}`} />
        ))}
      </div>
    </div>
  );
}

/** bare: inside a frame that already pads the page (the settings frame). */
export function PageSkeleton({ bare = false }: { bare?: boolean } = {}) {
  return (
    <div className={bare ? "max-w-3xl" : "mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] md:px-8 md:pt-5"} aria-busy="true" aria-label="Loading">
      <Bar className="mb-2 h-7 w-44" />
      <Bar className="mb-6 h-4 w-80 max-w-full" />
      <div className="card space-y-3 p-4">
        {Array.from({ length: 5 }, (_, i) => (
          <Bar key={i} className="h-10 w-full" />
        ))}
      </div>
    </div>
  );
}
