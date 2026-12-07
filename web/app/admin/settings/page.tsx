import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Panel } from "@/components/stat";
import { requireRole } from "@/lib/auth";
import { SETTING_FIELDS } from "@/lib/admin/settings-fields";
import { getServerSupabase } from "@/lib/supabase/server";
import { fmtDateTime } from "@/lib/time";
import { SettingsForm } from "./_components/settings-form";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  await requireRole("admin");
  const db = await getServerSupabase();
  const [{ data: g, error }, overrides] = await Promise.all([
    db.from("settings").select("*").is("course_id", null).single(),
    db.from("settings").select("course_id, courses(id, code, name)").not("course_id", "is", null),
  ]);
  if (error) throw new Error(error.message);
  const initial = Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, g[f.key] as number]));
  const courses = (overrides.data ?? []).map((o) => o.courses as unknown as { id: string; code: string; name: string }).filter(Boolean);

  return (
    <>
      <PageHeader title="Settings" description={`Attendance and verification rules for every course. Last changed ${fmtDateTime(g.updated_at)}.`} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Panel title="Rules">
          <div className="px-4 py-5"><SettingsForm kind="global" initial={initial} emailProxyAlerts={!!g.email_proxy_alerts} /></div>
        </Panel>
        <Panel title="Courses with their own settings" className="self-start">
          {courses.length === 0 ? (
            <p className="px-4 py-4 text-sm text-muted-foreground">None. Any course can override these values on its page.</p>
          ) : (
            <ul className="px-4 py-3 text-sm">
              {courses.map((c) => <li key={c.id} className="py-1"><Link href={`/admin/courses/${c.id}#settings`} className="underline-offset-4 hover:underline"><span className="font-mono text-xs text-muted-foreground">{c.code}</span> {c.name}</Link></li>)}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
