import { sql } from "drizzle-orm";
import { db } from "@/db";

/** True when this inbox already has an open task saying nearly the same thing (e.g. a reminder mail for the same bill). */
export async function similarOpenTask(accountId: string, title: string) {
  const rows = (await db.execute(sql`
    select 1 from tasks
    where status = 'open' and account_id = ${accountId} and similarity(title, ${title}) > 0.55
    limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}
