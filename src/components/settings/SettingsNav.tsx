"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { SETTINGS_PAGES, SETTINGS_TABS } from "./sections";

const item = (on: boolean) =>
  `flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-sm whitespace-nowrap transition ${on ? "bg-accent-soft font-semibold text-accent" : "border border-line text-muted hover:bg-surface-2 hover:text-fg md:border-transparent"}`;

/** One list for every settings screen: side list on desktop, scrolling chips on the phone. */
export function SettingsNav() {
  const path = usePathname();
  const tab = useSearchParams().get("tab");
  const onSettings = path === "/settings";
  const activeTab = onSettings ? (SETTINGS_TABS.some((t) => t.key === tab) ? tab : "general") : null;
  const nav = useRef<HTMLElement>(null);
  // phone: keep the open section's chip in view
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [path, tab]);

  return (
    <nav
      ref={nav}
      aria-label="Settings sections"
      className="-mx-4 mb-4 flex gap-1.5 overflow-x-auto px-4 pb-1 md:sticky md:top-5 md:mx-0 md:mb-0 md:flex-col md:gap-0.5 md:self-start md:overflow-visible md:px-0 [&::-webkit-scrollbar]:hidden"
    >
      {SETTINGS_TABS.map((t) => (
        <Link key={t.key} href={`/settings?tab=${t.key}`} aria-current={activeTab === t.key ? "page" : undefined} className={item(activeTab === t.key)}>
          <t.icon className="size-4 shrink-0" />
          <span>{t.label}</span>
        </Link>
      ))}
      <span className="hidden px-3 pt-4 pb-1 text-[0.6875rem] font-semibold tracking-wider text-faint uppercase md:block">More</span>
      {SETTINGS_PAGES.map((l) => {
        const on = path === l.href || path.startsWith(`${l.href}/`);
        return (
          <Link key={l.href} href={l.href} aria-current={on ? "page" : undefined} className={item(on)}>
            <l.icon className="size-4 shrink-0" />
            <span>{l.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
