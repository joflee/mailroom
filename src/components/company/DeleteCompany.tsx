"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";

/** Danger zone: the button only wakes up once the company name is typed exactly. */
export function DeleteCompany({ id, name, action }: { id: string; name: string; action: (fd: FormData) => void | Promise<void> }) {
  const [typed, setTyped] = useState("");
  const ok = typed.trim() === name;
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={id} />
      <div className="min-w-48 flex-1">
        <label className="label" htmlFor="confirm">
          Type “{name}” to confirm
        </label>
        <input id="confirm" name="confirm" className="input" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </div>
      <button className="btn bg-danger-fill text-white disabled:opacity-40" disabled={!ok}>
        <Trash2 className="size-4" /> Delete company
      </button>
    </form>
  );
}
