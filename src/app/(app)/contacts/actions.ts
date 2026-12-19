"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/auth/session";
import { refreshContacts } from "@/lib/contacts";

export async function refreshContactsNow() {
  await requireOwner();
  await refreshContacts();
  revalidatePath("/contacts");
}
