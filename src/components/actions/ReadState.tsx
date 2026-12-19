"use client";

import { startTransition, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { MailOpen } from "lucide-react";

/** Marks the opened mail read once (after it is on screen — never on link prefetch). */
export function MarkReadOnOpen({ messageId, unread }: { messageId: string; unread: boolean }) {
  const router = useRouter();
  const done = useRef(false);
  useEffect(() => {
    if (!unread || done.current) return;
    done.current = true;
    fetch(`/api/messages/${messageId}/read`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ read: true }) })
      // let the mail paint first, then update the unread counts quietly in the background
      .then(() => setTimeout(() => startTransition(() => router.refresh()), 1200));
  }, [messageId, unread, router]);
  return null;
}

export function MarkUnreadButton({ messageId, backHref }: { messageId: string; backHref: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="Mark unread"
      title="Mark unread"
      onClick={async () => {
        await fetch(`/api/messages/${messageId}/read`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ read: false }) });
        router.push(backHref);
      }}
    >
      <MailOpen className="size-4" />
    </button>
  );
}
