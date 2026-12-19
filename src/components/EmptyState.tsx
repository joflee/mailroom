import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function EmptyState({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      {/* like Apple's "content unavailable" view: a quiet symbol, a title, one line of what to do next */}
      <Icon className="mb-3 size-11 text-faint" strokeWidth={1.4} aria-hidden />
      <p className="text-[1.0625rem] font-semibold">{title}</p>
      {children && <div className="mt-1 max-w-xs text-sm text-muted">{children}</div>}
    </div>
  );
}
