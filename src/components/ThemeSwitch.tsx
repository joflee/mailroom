"use client";

import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

type Theme = "system" | "light" | "dark";
const listeners = new Set<() => void>();
const read = (): Theme => {
  try {
    const t = localStorage.getItem("theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
};

function apply(t: Theme) {
  try {
    if (t === "system") localStorage.removeItem("theme");
    else localStorage.setItem("theme", t);
  } catch {}
  const root = document.documentElement;
  if (t === "system") delete root.dataset.theme;
  else root.dataset.theme = t;
  const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", dark ? "#0b0b0c" : "#f2f2f7"));
  listeners.forEach((l) => l());
}

/** Light / Dark / follow the device — saved on this device. */
export function ThemeSwitch() {
  const theme = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => "system" as Theme,
  );
  const opts: [Theme, string, typeof Sun][] = [
    ["light", "Light", Sun],
    ["dark", "Dark", Moon],
    ["system", "Auto", Monitor],
  ];
  return (
    // segmented control: grey track, the chosen segment raised
    <div role="radiogroup" aria-label="Appearance" className="inline-flex rounded-[10px] bg-fill p-0.5 text-[0.8125rem]">
      {opts.map(([k, label, Icon]) => (
        <button
          key={k}
          role="radio"
          aria-checked={theme === k}
          onClick={() => apply(k)}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 font-medium transition ${theme === k ? "bg-surface text-fg shadow-[0_1px_3px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.04)]" : "text-muted hover:text-fg"}`}
        >
          <Icon className="size-4" /> {label}
        </button>
      ))}
    </div>
  );
}
