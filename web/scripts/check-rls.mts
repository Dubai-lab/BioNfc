/** Signs in as each demo role and counts the rows RLS lets it see.  npm run check:rls */
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
config({ path: ".env.local", quiet: true });
const mk = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
const tables = ["profiles","students","attendance_records","class_sessions","scan_events","alerts","audit_log","device_keys","cards","card_flags","email_outbox","device_commands"];
const rows: Record<string, Record<string, string>> = {};
// demo logins are <SMTP_USER name>+<role>@<domain>, password DEMO_PASSWORD (see scripts/seed.ts)
const [local, domain] = (process.env.SMTP_USER ?? "demo@biofrid.test").toLowerCase().split("@");
const demo = (role: string) => `${local}+${role}@${domain}`;
for (const [who, email] of [["anon", null], ["student", demo("student")], ["instructor", demo("instructor")], ["admin", demo("admin")]] as const) {
  const c = mk();
  if (email) { const { error } = await c.auth.signInWithPassword({ email, password: process.env.DEMO_PASSWORD! }); if (error) throw error; }
  for (const t of tables) {
    const { count, error } = await c.from(t).select("*", { count: "exact", head: true });
    (rows[t] ??= {})[who] = error ? `err` : String(count);
  }
  if (who === "student") {
    const { error } = await c.from("profiles").update({ role: "admin" }).eq("email", email);
    const { data } = await c.from("profiles").select("role").eq("email", email!).single();
    console.log("student tries to make self admin →", error ? "blocked: " + error.message : "no error", "| role now:", data?.role);
    const ins = await c.from("attendance_records").insert({ session_id: "00000000-0000-0000-0000-000000000000", student_id: "00000000-0000-0000-0000-000000000000" });
    console.log("student tries to insert attendance →", ins.error ? "blocked" : "ALLOWED");
  }
}
console.table(rows);
