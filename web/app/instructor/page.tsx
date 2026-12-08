import type { Metadata } from "next";
import Link from "next/link";
import { LiveRefresh } from "@/components/live-refresh";
import { SessionBadge } from "@/components/status-badge";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel, Stat } from "@/components/stat";
import { TodayTable } from "@/components/today-table";
import { PasswordChangedToast } from "@/components/password-changed-toast";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { getGlobalSettings, getTodayClasses } from "@/lib/queries/today";
import { effectiveStatus, type FinalStatus, type RecordLike } from "@/lib/attendance/status";
import { fmtDate, fmtDateTime, fmtTime, greeting } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Today" };

interface SessionRow {
  id: string;
  session_date: string;
  opened_at: string | null;
  scheduled_start: string;
  closed_at: string | null;
  closed_by: string | null;
  high_security: boolean;
  courses: { code: string; name: string } | null;
  attendance_records: (RecordLike & { suspected_proxy: boolean; proxy_review: string | null })[];
}

export default async function InstructorHome() {
  const profile = await requireRole("instructor");
  const supabase = await getServerSupabase();
  const now = new Date();
  const settings = await getGlobalSettings(supabase);

  const [today, courses, sessions, alerts, pending] = await Promise.all([
    getTodayClasses(supabase, { instructorId: profile.id, lateAlertMin: settings.instructor_late_alert_min, now }),
    supabase.from("courses").select("id, code, name, enrollments(count)").eq("instructor_id", profile.id).order("code"),
    supabase
      .from("class_sessions")
      .select("id, session_date, opened_at, scheduled_start, closed_at, closed_by, high_security, courses!inner(code, name, instructor_id), attendance_records(final_status, override_status, suspected_proxy, proxy_review)")
      .eq("courses.instructor_id", profile.id)
      .eq("status", "closed")
      .order("scheduled_start", { ascending: false })
      .limit(8),
    supabase.from("alerts").select("id, type, message, created_at").eq("recipient_id", profile.id).is("read_at", null).order("created_at", { ascending: false }).limit(5),
    // RLS: only records of this instructor's sessions
    supabase.from("attendance_records").select("id", { count: "exact", head: true }).eq("suspected_proxy", true).eq("proxy_review", "pending"),
  ]);
  for (const r of [courses, sessions, alerts, pending]) if (r.error) throw new Error(r.error.message);

  const recent = (sessions.data ?? []) as unknown as SessionRow[];
  const pendingReviews = pending.count ?? 0;
  const liveNow = today.filter((c) => c.state === "open" && c.session);

  return (
    <>
      <PasswordChangedToast />
      <LiveRefresh
        channel={`instructor-home:${profile.id}`}
        sources={[{ table: "class_sessions" }, { table: "alerts", filter: `recipient_id=eq.${profile.id}` }, { table: "attendance_records" }]}
      />
      <PageHeader
        title={`Good ${greeting(now)}, ${profile.full_name.split(" ")[0]}`}
        description={`${fmtDate(now)} · open and close classes on the reader with your fingerprint`}
      />

      {liveNow.map((c) => (
        <Link
          key={c.slotId}
          href={`/instructor/sessions/${c.session!.id}`}
          className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-ok/40 bg-ok/5 px-4 py-3 text-sm transition-colors hover:bg-ok/10"
        >
          <SessionBadge state="open">Live</SessionBadge>
          <span><span className="font-mono text-xs text-muted-foreground">{c.code}</span> <span className="font-medium">{c.name}</span> is open since {fmtTime(c.session!.opened_at!)}</span>
          <span className="ml-auto font-medium text-ok underline-offset-4">Open the live page →</span>
        </Link>
      ))}

      <div className="grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-4">
        <Stat label="Classes today" value={today.length} />
        <Stat label="My courses" value={courses.data?.length ?? 0} />
        <Stat label="Proxy reviews waiting" value={pendingReviews} tone={pendingReviews ? "proxy" : undefined} note={<Link href="/instructor/reviews" className="underline-offset-4 hover:underline">Open the review list</Link>} />
        <Stat label="Unread alerts" value={alerts.data?.length ?? 0} />
      </div>

      <div className="mt-10 grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <div className="grid content-start gap-6">
          <Panel title="Today">
            <TodayTable classes={today} sessionBase="/instructor/sessions" />
          </Panel>

          <Panel title="Recent sessions">
            {recent.length === 0 ? (
              <Empty>No closed sessions yet.</Empty>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm nums">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th className="px-4 py-2 font-normal">Date</th>
                      <th className="px-4 py-2 font-normal">Course</th>
                      <th className="px-4 py-2 font-normal">Opened</th>
                      <th className="px-4 py-2 text-right font-normal">Present</th>
                      <th className="px-4 py-2 text-right font-normal">Late</th>
                      <th className="px-4 py-2 text-right font-normal">Absent</th>
                      <th className="px-4 py-2 text-right font-normal">Proxy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((s) => {
                      const count = (st: FinalStatus) => s.attendance_records.filter((r) => effectiveStatus(r) === st).length;
                      const lateOpen = s.opened_at && new Date(s.opened_at).getTime() - new Date(s.scheduled_start).getTime() > settings.instructor_late_alert_min * 60_000;
                      return (
                        <tr key={s.id} className="border-t border-border/70">
                          <td className="px-4 py-3 whitespace-nowrap">{fmtDate(s.session_date)}</td>
                          <td className="px-4 py-3">
                            <span className="font-mono text-xs text-muted-foreground">{s.courses?.code}</span>{" "}
                            <Link href={`/instructor/sessions/${s.id}`} className="underline-offset-4 hover:underline">{s.courses?.name}</Link>
                            {s.closed_by === "system" && <span className="ml-2 text-xs text-late">auto-closed</span>}
                          </td>
                          <td className={cn("px-4 py-3 font-mono text-xs", lateOpen && "text-late")}>{s.opened_at ? fmtTime(s.opened_at) : "—"}</td>
                          <td className="px-4 py-3 text-right">{count("present")}</td>
                          <td className="px-4 py-3 text-right">{count("late")}</td>
                          <td className="px-4 py-3 text-right">{count("absent") + count("no_checkout")}</td>
                          <td className={cn("px-4 py-3 text-right", count("suspected_proxy") > 0 && "font-medium text-proxy")}>{count("suspected_proxy")}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>

        <div className="grid content-start gap-6">
          <Panel title="My courses">
            {(courses.data ?? []).length === 0 ? (
              <Empty>You are not assigned to any course yet.</Empty>
            ) : (
              <ul>
                {(courses.data ?? []).map((c) => (
                  <li key={c.id} className="flex items-center justify-between border-t border-border/70 px-4 py-3 text-sm first:border-t-0">
                    <span>
                      <span className="font-mono text-xs text-muted-foreground">{c.code}</span>{" "}
                      <Link href={`/instructor/courses/${c.id}`} className="font-medium underline-offset-4 hover:underline">{c.name}</Link>
                    </span>
                    <span className="text-xs text-muted-foreground nums">
                      {(c.enrollments as unknown as { count: number }[])[0]?.count ?? 0} enrolled
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Alerts for you" action={<Link href="/instructor/alerts" className="text-xs text-muted-foreground underline underline-offset-4">All alerts</Link>}>
            {(alerts.data ?? []).length === 0 ? (
              <Empty>No unread alerts.</Empty>
            ) : (
              <ul>
                {(alerts.data ?? []).map((a) => (
                  <li key={a.id} className="border-t border-border/70 px-4 py-3 first:border-t-0">
                    <p className="text-xs text-muted-foreground">{fmtDateTime(a.created_at)}</p>
                    <p className={cn("mt-0.5 text-sm", a.type === "suspected_proxy" && "text-proxy")}>{a.message}</p>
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
