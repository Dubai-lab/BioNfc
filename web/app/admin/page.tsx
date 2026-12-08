import Link from "next/link";
import type { Metadata } from "next";
import { subDays } from "date-fns";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel, Stat } from "@/components/stat";
import { TodayTable } from "@/components/today-table";
import { PasswordChangedToast } from "@/components/password-changed-toast";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { getGlobalSettings, getTodayClasses } from "@/lib/queries/today";
import { attendancePct, type RecordLike } from "@/lib/attendance/status";
import { fmtDate, fmtDateTime, greeting, kigaliDate } from "@/lib/time";
import { cn, plural } from "@/lib/utils";

export const metadata: Metadata = { title: "Dashboard" };

const ONLINE_MS = 2 * 60_000;

export default async function AdminDashboard() {
  const profile = await requireRole("admin");
  const supabase = await getServerSupabase();
  const now = new Date();
  const from14 = kigaliDate(subDays(now, 14));

  const settings = await getGlobalSettings(supabase);
  const [today, students, instructors, courses, devices, alerts, proxyQueue, recent] = await Promise.all([
    getTodayClasses(supabase, { lateAlertMin: settings.instructor_late_alert_min, now }),
    supabase.from("students").select("profile_id", { count: "exact", head: true }),
    supabase.from("instructors").select("profile_id", { count: "exact", head: true }),
    supabase.from("courses").select("id", { count: "exact", head: true }).eq("active", true),
    supabase.from("devices").select("id, name, last_seen_at, queue_length, stored_templates, fp_capacity, firmware, rooms(name)").order("name"),
    supabase.from("alerts").select("id, type, message, created_at, read_at").is("recipient_id", null).order("created_at", { ascending: false }).limit(6),
    supabase.from("attendance_records").select("id", { count: "exact", head: true }).eq("suspected_proxy", true).eq("proxy_review", "pending"),
    supabase
      .from("attendance_records")
      .select("final_status, override_status, class_sessions!inner(session_date)")
      .gte("class_sessions.session_date", from14),
  ]);

  for (const r of [students, instructors, courses, devices, alerts, proxyQueue, recent]) {
    if (r.error) throw new Error(r.error.message);
  }

  const pct14 = attendancePct((recent.data ?? []) as unknown as RecordLike[]);
  const openNow = today.filter((c) => c.state === "open").length;
  const notOpened = today.filter((c) => c.state === "late").length;

  return (
    <>
      <PasswordChangedToast />
      <PageHeader
        title={`Good ${greeting(now)}, ${profile.full_name.split(" ")[0]}`}
        description={`${fmtDate(now)} · ${plural(today.length, "class", "classes")} on the timetable today`}
      />

      <div className="grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-4">
        <Stat label="Open right now" value={openNow} note={notOpened ? `${notOpened} not opened on time` : "All on schedule"} tone={notOpened ? "late" : undefined} />
        <Stat label="Proxy reviews waiting" value={proxyQueue.count ?? 0} tone={(proxyQueue.count ?? 0) > 0 ? "proxy" : undefined} note={<Link href="/admin/proxy" className="underline-offset-4 hover:underline">Open the review queue</Link>} />
        <Stat label="Attendance, last 14 days" value={pct14 === null ? "—" : `${pct14}%`} note={`Warning threshold ${settings.attendance_warning_pct}%`} />
        <Stat label="People" value={(students.count ?? 0) + (instructors.count ?? 0)} note={[plural(students.count ?? 0, "student"), plural(instructors.count ?? 0, "instructor"), plural(courses.count ?? 0, "course")].join(" · ")} />
      </div>

      <div className="mt-10 grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <Panel title="Today's classes">
          <TodayTable classes={today} showInstructor sessionBase="/admin/sessions" />
        </Panel>

        <div className="grid content-start gap-6">
          <Panel title="Devices" action={<Link href="/admin/devices" className="text-xs text-muted-foreground underline underline-offset-4">Manage</Link>}>
            {(devices.data ?? []).length === 0 ? (
              <Empty>No devices registered yet.</Empty>
            ) : (
              <ul>
                {(devices.data ?? []).map((d) => {
                  const online = d.last_seen_at && now.getTime() - new Date(d.last_seen_at).getTime() < ONLINE_MS;
                  return (
                    <li key={d.id} className="flex items-start justify-between gap-4 border-t border-border/70 px-4 py-3 first:border-t-0">
                      <div>
                        <p className="text-sm font-medium">{d.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {d.last_seen_at ? `Last seen ${fmtDateTime(d.last_seen_at)}` : "Never connected"}
                          {" · "}
                          {d.stored_templates ?? 0}/{d.fp_capacity} fingerprints
                        </p>
                      </div>
                      <span className={cn("mt-0.5 inline-flex items-center gap-1.5 text-xs", online ? "text-ok" : "text-muted-foreground")}>
                        <span className={cn("size-1.5 rounded-full", online ? "bg-ok" : "bg-muted-foreground/50")} />
                        {online ? `Online${d.queue_length ? ` · ${d.queue_length} queued` : ""}` : "Offline"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel title="Latest alerts" action={<Link href="/admin/alerts" className="text-xs text-muted-foreground underline underline-offset-4">All alerts</Link>}>
            {(alerts.data ?? []).length === 0 ? (
              <Empty>Nothing needs your attention.</Empty>
            ) : (
              <ul>
                {(alerts.data ?? []).map((a) => (
                  <li key={a.id} className="border-t border-border/70 px-4 py-3 first:border-t-0">
                    <p className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className={cn("font-medium", a.type === "suspected_proxy" ? "text-proxy" : a.type === "instructor_late" ? "text-late" : "text-foreground")}>
                        {ALERT_LABEL[a.type] ?? a.type}
                      </span>
                      · {fmtDateTime(a.created_at)}
                    </p>
                    <p className="mt-0.5 text-sm">{a.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}

const ALERT_LABEL: Record<string, string> = {
  instructor_late: "Instructor late",
  suspected_proxy: "Suspected proxy",
  auto_closed: "Auto-closed",
  early_end: "Ended early",
  device_offline: "Device offline",
  low_attendance: "Low attendance",
};
