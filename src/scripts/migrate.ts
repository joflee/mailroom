import path from "node:path";
import postgres from "postgres";
import { readMigrationFiles } from "drizzle-orm/migrator";

// Applies drizzle/ migrations. Same bookkeeping as drizzle's own migrator (drizzle.__drizzle_migrations: hash +
// folderMillis), so databases migrated before keep working, but each migration commits on its own: Postgres won't use
// an enum value added by ALTER TYPE ... ADD VALUE until it is committed, and a later migration relies on one.
async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  await sql`CREATE EXTENSION IF NOT EXISTS vector`;
  await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`;
  await sql`CREATE SCHEMA IF NOT EXISTS drizzle`;
  await sql`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`;

  const migrations = readMigrationFiles({ migrationsFolder: path.resolve(process.cwd(), "drizzle") });
  const [last] = await sql<{ created_at: string }[]>`select created_at from drizzle.__drizzle_migrations order by created_at desc limit 1`;
  const after = last ? Number(last.created_at) : -Infinity;

  let applied = 0;
  for (const m of migrations) {
    if (m.folderMillis <= after) continue;
    await sql.begin(async (tx) => {
      for (const stmt of m.sql) if (stmt.trim()) await tx.unsafe(stmt);
      await tx`insert into drizzle.__drizzle_migrations (hash, created_at) values (${m.hash}, ${m.folderMillis})`;
    });
    applied++;
  }
  console.log(applied ? `migrations applied: ${applied}` : "database is up to date");
  await sql.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
