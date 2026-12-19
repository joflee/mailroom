"use client";

import { Select, type SelectOption } from "./ui/Select";

/** A drop-down inside a GET form that submits as soon as it changes. */
export function AutoSubmitSelect({ name, defaultValue, options, "aria-label": label }: { name: string; defaultValue: string; options: SelectOption[]; "aria-label": string }) {
  return <Select name={name} defaultValue={defaultValue} options={options} aria-label={label} autoSubmit className="h-9 min-w-36 rounded-xl border border-line bg-surface px-2.5 text-[0.8125rem] outline-none focus-visible:border-accent" />;
}
