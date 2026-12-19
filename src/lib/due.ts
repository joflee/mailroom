// shared by the server Tasks page and the client task boxes (no "use client")
const p2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

/** "Today", "Tomorrow", "Fri, 4 Dec" — and overdue in red. */
export function dueLabel(due: string | null) {
  if (!due) return null;
  const today = ymd(new Date());
  const tm = new Date();
  tm.setDate(tm.getDate() + 1);
  if (due < today) return { text: `Overdue · ${new Date(`${due}T00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`, late: true };
  if (due === today) return { text: "Today", late: false };
  if (due === ymd(tm)) return { text: "Tomorrow", late: false };
  return { text: new Date(`${due}T00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }), late: false };
}

