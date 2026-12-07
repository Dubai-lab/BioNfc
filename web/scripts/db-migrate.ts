/**
 * Applies SQL files in supabase/migrations/ (in name order) to the Supabase
 * project through the Management API. Each applied file is recorded in
 * private.schema_migrations so it runs only once.
 *
 *   npm run db:migrate            apply pending migrations
 *   npm run db:migrate -- --list  show applied / pending
 *
 * Needs SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF in .env.local.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runSql } from "./lib/management-api";

const dir = join(process.cwd(), "supabase", "migrations");

async function main() {
  await runSql(`
    create schema if not exists private;
    create table if not exists private.schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    );`);

  const applied = new Set(
    (await runSql<{ name: string }>("select name from private.schema_migrations")).map((r) => r.name),
  );
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

  if (process.argv.includes("--list")) {
    for (const f of files) console.log(`${applied.has(f) ? "applied" : "pending"}  ${f}`);
    return;
  }

  const pending = files.filter((f) => !applied.has(f));
  if (pending.length === 0) {
    console.log("Database is up to date.");
    return;
  }

  for (const f of pending) {
    const sql = readFileSync(join(dir, f), "utf8");
    process.stdout.write(`Applying ${f} … `);
    // One request = one transaction, so a failing file leaves nothing half-applied.
    await runSql(`begin;\n${sql}\ninsert into private.schema_migrations (name) values ('${f.replace(/'/g, "''")}');\ncommit;`);
    console.log("done");
  }
}

main().catch((err: unknown) => {
  console.error("\nMigration failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
