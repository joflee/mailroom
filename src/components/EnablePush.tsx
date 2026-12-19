"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";

function b64ToBytes(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Turn browser notifications for urgent mail, leads and orders on or off on this device. */
export function EnablePush({ publicKey, className = "" }: { publicKey: string; className?: string }) {
  const [state, setState] = useState<"loading" | "unsupported" | "off" | "on" | "blocked">("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !publicKey) return setState("unsupported");
      if (Notification.permission === "denied") return setState("blocked");
      const reg = await navigator.serviceWorker.register("/sw.js");
      setState((await reg.pushManager.getSubscription()) ? "on" : "off");
    })();
  }, [publicKey]);

  async function toggle() {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await fetch("/api/push/subscribe", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: existing.endpoint }) });
        await existing.unsubscribe();
        setState("off");
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== "granted") return setState(perm === "denied" ? "blocked" : "off");
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      const res = await fetch("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
      setState(res.ok ? "on" : "off");
    } finally {
      setBusy(false);
    }
  }

  if (state === "unsupported") return <p className={`text-sm text-muted ${className}`}>This browser can&apos;t show notifications. On iPhone, add the app to the Home Screen first.</p>;
  if (state === "blocked") return <p className={`text-sm text-muted ${className}`}>Notifications are blocked for this site in the browser settings.</p>;
  return (
    <button onClick={toggle} disabled={busy || state === "loading"} className={`${state === "on" ? "btn-ghost" : "btn"} ${className}`}>
      {state === "on" ? <BellOff className="size-4" /> : <Bell className="size-4" />}
      {state === "on" ? "Turn off notifications" : "Turn on notifications"}
    </button>
  );
}
