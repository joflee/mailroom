/** Preset times for Snooze and Send Later, in the viewer's local time. */
export function presets(now = new Date()) {
  const at = (d: Date, h: number, m = 0) => {
    const x = new Date(d);
    x.setHours(h, m, 0, 0);
    return x;
  };
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const sat = new Date(now);
  sat.setDate(now.getDate() + ((6 - now.getDay() + 7) % 7 || 7));
  const mon = new Date(now);
  mon.setDate(now.getDate() + ((1 - now.getDay() + 7) % 7 || 7));
  // "Later today" = 3 hours on, rounded to the hour; only offered between 7 am and 8 pm
  const laterToday = new Date(now.getTime() + 3 * 3600_000);
  laterToday.setMinutes(0, 0, 0);
  const offerLater = now.getHours() >= 7 && laterToday.getDate() === now.getDate() && laterToday.getHours() <= 21;
  const list = [
    ...(offerLater ? [{ key: "later", label: "Later today", at: laterToday }] : []),
    { key: "tomorrow", label: "Tomorrow morning", at: at(tomorrow, 9) },
    { key: "weekend", label: "This weekend", at: at(sat, 10) },
    { key: "nextweek", label: "Next week", at: at(mon, 9) },
  ];
  return list;
}

export const fmtWhen = (d: Date) =>
  d.toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

/** value for <input type="datetime-local"> */
export function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
