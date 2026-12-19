"use client";

import { useLinkStatus } from "next/link";

/** Inside a row's <Link>: the row lights up the moment it is clicked, while the mail loads. */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return pending ? <span aria-hidden className="pointer-events-none absolute inset-0 animate-pulse rounded-xl bg-accent/10" /> : null;
}
