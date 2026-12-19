import { eq, sql, type SQL } from "drizzle-orm";
import { schema } from "@/db";

export type Viewer = { id: string; role: "owner" | "staff" };

/**
 * Row filter on `accounts` that every mail query must include.
 * Staff never see personal-account mail. Enforced in SQL, not only in the UI.
 */
export function visibleAccounts(viewer: Viewer): SQL {
  if (viewer.role === "owner") return sql`true`;
  return eq(schema.accounts.isPersonal, false);
}
