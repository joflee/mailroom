import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as { __pg?: ReturnType<typeof postgres> };

function client() {
  if (!globalForDb.__pg) {
    // postgres-js connects lazily, so a missing URL only fails on the first query
    // (lets `next build` run without a database).
    globalForDb.__pg = postgres(process.env.DATABASE_URL ?? "postgres://missing-database-url@localhost/none", {
      max: 10,
    });
  }
  return globalForDb.__pg;
}

export const db = drizzle({ client: client(), schema });
export { schema };
