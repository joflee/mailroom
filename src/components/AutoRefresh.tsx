"use client";

import { startTransition, useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Keeps the screen fresh without re-rendering for nothing: polls a tiny fingerprint and only
 * refreshes when mail, counts or statuses actually changed.
 */
export function AutoRefresh({ seconds = 20 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    let last: string | null = null;
    let lastCheck = 0;
    let stopped = false;
    const check = async () => {
      if (document.visibilityState !== "visible" || Date.now() - lastCheck < 4000) return;
      lastCheck = Date.now();
      try {
        const res = await fetch("/api/inbox/version", { cache: "no-store" });
        if (!res.ok || stopped) return;
        const { v } = (await res.json()) as { v: string };
        if (last !== null && v !== last) startTransition(() => router.refresh());
        last = v;
      } catch {
        /* offline: try again next tick */
      }
    };
    void check();
    const id = setInterval(check, seconds * 1000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    return () => {
      stopped = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
    };
  }, [router, seconds]);
  return null;
}
