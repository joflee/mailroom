import { Inbox } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { EmptyState } from "@/components/EmptyState";
import { KeepScroll } from "@/components/mail/KeepScroll";
import { SenderMailsPane, SendersPane, parseCleanup } from "@/components/cleanup/CleanupPanes";

/**
 * Clean up — senders (or domains) on the left, the picked one's mail on the right; opening a mail adds
 * it as a third pane (/m/[id]?from=cleanup). Phones show one pane at a time, with Back.
 */
export default async function CleanupPage({ searchParams }: PageProps<"/cleanup">) {
  const user = await requireUser();
  const c = parseCleanup(user, await searchParams);

  return (
    <div className="md:flex md:h-[calc(100dvh-16px)]">
      <KeepScroll
        id={`cleanup:${c.by}`}
        nav={false}
        className={`${c.pick ? "hidden md:block" : ""} md:w-[300px] md:shrink-0 md:overflow-y-auto md:overscroll-contain md:border-r md:border-line lg:w-[340px]`}
      >
        <SendersPane user={user} {...c} />
      </KeepScroll>
      <div className={`${c.pick ? "" : "hidden md:block"} min-w-0 md:flex-1 md:overflow-y-auto md:overscroll-contain`}>
        {c.pick ? (
          <SenderMailsPane user={user} {...c} />
        ) : (
          <div className="flex h-full items-center justify-center p-8">
            <EmptyState icon={Inbox} title="Pick a sender">Their mail shows here, with Unsubscribe and Delete all.</EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}
