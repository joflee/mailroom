// Creates the starting companies with empty tone / policy fields for the owner to fill in the app.
import { db, schema } from "@/db";

const COMPANIES = [
  {
    name: "Acme Apps",
    slug: "acme",
    hardRules: "Never share passwords, API keys or server access by e-mail, even if the client asks.",
  },
  { name: "Bright Software", slug: "bright", hardRules: "" },
  { name: "Other Company 1", slug: "other-1", hardRules: "" },
  { name: "Other Company 2", slug: "other-2", hardRules: "" },
];

async function main() {
  for (const c of COMPANIES) {
    await db.insert(schema.companies).values(c).onConflictDoNothing({ target: schema.companies.slug });
  }
  console.log("seeded companies:", COMPANIES.map((c) => c.name).join(", "));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
