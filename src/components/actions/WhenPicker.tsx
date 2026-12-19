"use client";

import { Select } from "@/components/ui/Select";
import { useMemo, useState } from "react";

const p2 = (n: number) => String(n).padStart(2, "0");

/**
 * Pick a day and a time, always shown the Indian way ("Fri, 27 Nov" · "6:30 pm"), whatever the
 * browser's language. Big selects so it works with a thumb on a phone.
 */
export function WhenPicker({ onPick, label, disabled = false }: { onPick: (d: Date) => void; label: string; disabled?: boolean }) {
  const days = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    const d = new Date();
    for (let i = 0; i < 60; i++) {
      const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
      const name = i === 0 ? "Today" : i === 1 ? "Tomorrow" : x.toLocaleDateString("en-IN", { weekday: "short" });
      out.push({
        value: `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`,
        label: `${name}, ${x.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`,
      });
    }
    return out;
  }, []);
  const times = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    for (let m = 0; m < 24 * 60; m += 30) {
      const h = Math.floor(m / 60);
      const mm = m % 60;
      out.push({ value: `${p2(h)}:${p2(mm)}`, label: `${h % 12 || 12}:${p2(mm)} ${h < 12 ? "am" : "pm"}` });
    }
    return out;
  }, []);
  const [day, setDay] = useState(days[1].value);
  const [time, setTime] = useState("09:00");
  const [now] = useState(() => Date.now()); // when the picker opened
  const at = new Date(`${day}T${time}:00`);
  const past = at.getTime() <= now + 60_000;

  return (
    <form
      className="mt-1 space-y-1.5 border-t border-line px-1.5 pt-2 pb-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (!past) onPick(at);
      }}
    >
      <div className="flex gap-1.5">
        <Select value={day} onChange={setDay} className="input min-h-9 flex-1 py-1 text-xs" aria-label="Day" options={days} />
        <Select value={time} onChange={setTime} className="input min-h-9 w-28 py-1 text-xs" aria-label="Time" options={times} menuWidth={140} />
      </div>
      {past && <p className="px-1 text-xs text-danger">That time has already passed.</p>}
      <button className="btn min-h-9 w-full text-xs" disabled={disabled || past}>{label}</button>
    </form>
  );
}
