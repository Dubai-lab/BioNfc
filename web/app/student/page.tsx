import type { Metadata } from "next";
import Link from "next/link";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel } from "@/components/stat";
import { StatusBadge } from "@/components/status-badge";
import { PasswordChangedToast } from "@/components/password-changed-toast";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { getGlobalSettings } from "@/lib/queries/today";
import { attendancePct, effectiveStatus, type FinalStatus } from "@/lib/attendance/status";
import { fmtDate, fmtTime } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "My attendance" };

interface Row {
  id: string;
  check_in_at: string | null;
  check_out_at: string | null;
  check_in_method: string | null;
  final_status: FinalStatus | null;
  override_status: FinalStatus | null;
  suspected_proxy: boolean;
  proxy_review: "pending" | "confirmed" | "cleared" | null;
  class_sessions: { session_date: string; course_id: string; courses: { code: string; name: string } | null } | null;
}

export default async function StudentHome({ searchParams }: PageProps<"/student">) {
  const profile = await requireRole("student");
  const sp = await searchParams;
  const courseFilter = typeof sp.course === "string" ? sp.course : null;
  const supabase = await getServerSupabase();
  const settings = await getGlobalSettings(supabase);

  const [student, enrollments, records] = await Promise.all([
    supabase.from("students").select("reg_number, programme, year_of_study").eq("profile_id", profile.id).maybeSingle(),
    supabase.from("enrollments").select("course_id, courses(code, name)").eq("student_id", profile.id),
    supabase
      .from("attendance_records")
      .select("id, check_in_at, check_out_at, check_in_method, final_status, override_status, suspected_proxy, proxy_review, class_sessions!inner(session_date, course_id, courses(code, name))")
      .eq("student_id", profile.id)
      .order("check_in_at", { ascending: false, nullsFirst: false }),
  ]);
  for (const r of [student, enrollments, records]) if (r.error) throw new Error(r.error.message);

  const rows = (records.data ?? []) as unknown as Row[];
  rows.sort((a, b) => (b.class_sessions?.session_date ?? "").localeCompare(a.class_sessions?.session_date ?? ""));
  const threshold = settings.attendance_warning_pct;
  const overall = attendancePct(rows);

  const perCourse = ((enrollments.data ?? []) as unknown as { course_id: string; courses: { code: string; name: string } | null }[])
    .map((e) => {
      const mine = rows.filter((r) => r.class_sessions?.course_id === e.course_id);
      return { id: e.course_id, code: e.courses?.code ?? "", name: e.courses?.name ?? "", sessions: mine.length, pct: attendancePct(mine) };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const shown = courseFilter ? rows.filter((r) => r.class_sessions?.course_id === courseFilter) : rows;
  const shownCourse = perCourse.find((c) => c.id === courseFilter);
  const underReview = rows.filter((r) => r.suspected_proxy && r.proxy_review === "pending").length;

  return (
    <>
      <PasswordChangedToast />
      <LiveRefresh channel={`student:${profile.id}`} sources={[{ table: "attendance_records", filter: `student_id=eq.${profile.id}` }]} />
      <PageHeader
        title={profile.full_name}
        description={[student.data?.reg_number, student.data?.programme, student.data?.year_of_study ? `Year ${student.data.year_of_study}` : null].filter(Boolean).join(" · ")}
      />

      {underReview > 0 && (
        <p className="mb-6 rounded-md border border-proxy/30 bg-proxy/5 px-4 py-3 text-sm text-proxy">
          {underReview === 1 ? "One of your records is" : `${underReview} of your records are`} under review because a
          fingerprint check failed. Until the review is done, {underReview === 1 ? "it counts" : "they count"} as absent.
          If you think this is a mistake, talk to your instructor.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr]">
        <Panel title="By course">
          {perCourse.length === 0 ? (
            <Empty>You are not enrolled in any course yet.</Empty>
          ) : (
            <ul>
              <li className="flex items-baseline justify-between border-b border-border px-4 py-4">
                <span className="text-sm text-muted-foreground">Overall</span>
                <span className={cn("font-serif text-3xl font-semibold nums", overall !== null && overall < threshold && "text-proxy")}>
                  {overall === null ? "—" : `${overall}%`}
                </span>
              </li>
              {perCourse.map((c) => {
                const low = c.pct !== null && c.pct < threshold;
                return (
                  <li key={c.id} className="border-t border-border/70 px-4 py-3 first:border-t-0">
                    <div className="flex items-baseline justify-between gap-4">
                      <span className="text-sm">
                        <span className="font-mono text-xs text-muted-foreground">{c.code}</span>{" "}
                        <Link href={courseFilter === c.id ? "/student" : `/student?course=${c.id}`} scroll={false} className={cn("font-medium underline-offset-4 hover:underline", courseFilter === c.id && "underline")}>{c.name}</Link>
                      </span>
                      <span className={cn("font-mono text-sm nums", low && "font-medium text-proxy")}>{c.pct === null ? "—" : `${c.pct}%`}</span>
                    </div>
                    <div className="mt-2 h-1 rounded-full bg-muted">
                      <div className={cn("h-1 rounded-full", low ? "bg-proxy" : "bg-primary")} style={{ width: `${c.pct ?? 0}%` }} />
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {c.sessions} {c.sessions === 1 ? "session" : "sessions"}
                      {low && ` · below the ${threshold}% requirement`}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel
          title={shownCourse ? `History: ${shownCourse.code} ${shownCourse.name}` : "History"}
          action={shownCourse ? <Link href="/student" scroll={false} className="text-xs text-muted-foreground underline underline-offset-4">All courses</Link> : undefined}
        >
          {shown.length === 0 ? (
            <Empty>No attendance recorded yet.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-normal">Date</th>
                    <th className="px-4 py-2 font-normal">Course</th>
                    <th className="px-4 py-2 font-normal">In</th>
                    <th className="px-4 py-2 font-normal">Out</th>
                    <th className="px-4 py-2 font-normal">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => {
                    const st = effectiveStatus(r);
                    return (
                      <tr key={r.id} className="border-t border-border/70">
                        <td className="px-4 py-3 whitespace-nowrap">{r.class_sessions ? fmtDate(r.class_sessions.session_date) : "—"}</td>
                        <td className="px-4 py-3">
                          <span className="font-mono text-xs text-muted-foreground">{r.class_sessions?.courses?.code}</span>{" "}
                          {r.class_sessions?.courses?.name}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs nums">{r.check_in_at ? fmtTime(r.check_in_at) : "—"}</td>
                        <td className="px-4 py-3 font-mono text-xs nums">{r.check_out_at ? fmtTime(r.check_out_at) : "—"}</td>
                        <td className="px-4 py-3">
                          <span className="flex flex-wrap items-center gap-1.5">
                            {st && <StatusBadge status={st} />}
                            {r.suspected_proxy && r.proxy_review === "pending" && <span className="text-xs text-proxy">under review</span>}
                            {r.suspected_proxy && r.proxy_review === "cleared" && <span className="text-xs text-muted-foreground">cleared</span>}
                            {r.override_status && <span className="text-xs text-muted-foreground">adjusted by instructor</span>}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
