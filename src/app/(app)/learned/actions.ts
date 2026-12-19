"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { audit } from "@/lib/audit";

export async function reviewNote(form: FormData) {
  const user = await requireOwner();
  const id = String(form.get("id"));
  const decision = String(form.get("decision"));
  const note = String(form.get("note") ?? "").trim().slice(0, 500);
  const companyId = String(form.get("companyId") ?? "") || null;
  if (decision !== "approved" && decision !== "rejected") return;
  await db
    .update(schema.agentMemory)
    .set({ status: decision, reviewedAt: new Date(), ...(note ? { note } : {}), ...(form.has("companyId") ? { companyId } : {}) })
    .where(eq(schema.agentMemory.id, id));
  await audit(`memory.${decision}`, { userId: user.id, target: id, details: note ? { note } : undefined });
  revalidatePath("/learned");
}

export async function addNote(form: FormData) {
  const user = await requireOwner();
  const note = String(form.get("note") ?? "").trim().slice(0, 500);
  const companyId = String(form.get("companyId") ?? "") || null;
  if (note.length < 3) return;
  await db.insert(schema.agentMemory).values({ note, companyId, source: "manual", status: "approved", reviewedAt: new Date() });
  await audit("memory.added", { userId: user.id, details: { note } });
  revalidatePath("/learned");
}
