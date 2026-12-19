import { Suspense, type ReactNode } from "react";
import { requireUser } from "@/lib/auth/session";
import { SettingsNav } from "./SettingsNav";

/**
 * Frame shared by /settings and the settings pages of their own (Inboxes, Companies, Signatures, Agents, What AI learned):
 * the section list stays on the left, so any other setting is one click away. Staff (who can't open most of them)
 * get the page without the list.
 */
export async function SettingsShell({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const pad = "mx-auto px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5";
  if (user.role !== "owner") return <div className={`${pad} max-w-5xl`}>{children}</div>;
  return (
    <div className={`${pad} max-w-6xl md:grid md:grid-cols-[200px_minmax(0,1fr)] md:gap-6`}>
      <Suspense>
        <SettingsNav />
      </Suspense>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
