import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel, Stat } from "@/components/stat";
import { buttonVariants } from "@/components/ui/button";
import { LiveRefresh } from "@/components/live-refresh";
import { requireRole } from "@/lib/auth";
import { getCourseReport } from "@/lib/queries/course-report";
import { getServerSupabase } from "@/lib/supabase/server";
import { fmtDate, fmtTime } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Course" };

export default async function InstructorCoursePage({ params }: PageProps<"/instructor/courses/[id]">) {
  await requireRole("instructor");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const r = await getCourseReport(await getServerSupabase(), id);
  if (!r) notFound();

  const closed = r.sessions.filter((s) => s.closedAt);
  const below = r.students.filter((s) => s.pct !== null && s.pct < r.threshold);
  const proxies = r.sessions.reduce((n, s) => n + s.counts.suspected_proxy, 0);
  const pending = r.sessions.reduce((n, s) => n + s.pendingReviews, 0);

  return (
    <>
      <LiveRefresh channel={`course:${id}`} sources={[{ table: "class_sessions", filter: `course_id=eq.${id}` }]} />
      <PageHeader
        title={`${r.course.code} ${r.course.name}`}
        description={<><Link href="/instructor/courses" className="underline-offset-4 hover:underline">My courses</Link> · {r.students.length} students · warning below {r.threshold}%</>}
        actions={<a href={`/api/export/course/${id}`} className={buttonVariants({ variant: "outline" })}>Export CSV</a>}
      />

      <div className="grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-4">
        <Stat label="Sessions held" value={closed.length} />
        <Stat label="Average attendance" value={r.overallPct === null ? "—" : `${r.overallPct}%`} tone={r.overallPct !== null && r.overallPct < r.threshold ? "proxy" : undefined} />
        <Stat label="Students below threshold" value={below.length} tone={below.length ? "late" : undefined} note={`under ${r.threshold}%`} />
        <Stat label="Suspected proxies" value={proxies} tone={pending ? "proxy" : undefined} note={pending ? <Link href="/instructor/reviews" className="underline-offset-4 hover:underline">{pending} waiting for review</Link> : "none waiting"} />
      </div>

      <div className="mt-10 grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Panel title="Sessions">
          {r.sessions.length === 0 ? <Empty>No session yet. Open the class on the reader with your fingerprint.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm nums">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-normal">Date</th>
                    <th className="px-4 py-2 font-normal">Opened</th>
                    <th className="px-4 py-2 font-normal">Taught</th>
                    <th className="px-4 py-2 text-right font-normal" title="Present / late">In</th>
                    <th className="px-4 py-2 text-right font-normal">Absent</th>
                    <th className="px-4 py-2 text-right font-normal">Proxy</th>
                  </tr>
                </thead>
                <tbody>
                  {r.sessions.map((s) => (
                    <tr key={s.id} className="border-t border-border/70">
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <Link href={`/instructor/sessions/${s.id}`} className="underline-offset-4 hover:underline">{fmtDate(s.date)}</Link>
                        {!s.closedAt && <span className="ml-2 text-xs font-medium text-ok">open</span>}
                      </td>
                      <td className={cn("px-4 py-2.5 font-mono text-xs", s.flags.instructor_late && "text-late")}>{s.openedAt ? fmtTime(s.openedAt) : "—"}</td>
                      <td className={cn("px-4 py-2.5 text-xs", s.flags.early_end && "text-proxy")}>
                        {s.flags.teaching_pct != null ? `${s.flags.teaching_pct}%` : "—"}{s.flags.auto_closed && " · auto-closed"}
                      </td>
                      <td className="px-4 py-2.5 text-right">{s.closedAt ? `${s.counts.present} / ${s.counts.late}` : "—"}</td>
                      <td className="px-4 py-2.5 text-right">{s.closedAt ? s.counts.absent + s.counts.no_checkout : "—"}</td>
                      <td className={cn("px-4 py-2.5 text-right", s.counts.suspected_proxy > 0 && "font-medium text-proxy")}>{s.closedAt ? s.counts.suspected_proxy : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel title="Students">
          {r.students.length === 0 ? <Empty>No student is enrolled. The admin manages enrollments.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm nums">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-normal">Student</th>
                    <th className="px-4 py-2 text-right font-normal">Attended</th>
                    <th className="px-4 py-2 text-right font-normal">%</th>
                  </tr>
                </thead>
                <tbody>
                  {r.students.map((s) => {
                    const low = s.pct !== null && s.pct < r.threshold;
                    return (
                      <tr key={s.studentId} className="border-t border-border/70">
                        <td className="px-4 py-2.5">
                          <span className="font-medium">{s.name}</span>
                          <span className="ml-2 font-mono text-xs text-muted-foreground">{s.regNumber}</span>
                          {s.suspected > 0 && <span className="ml-2 text-xs text-proxy">{s.suspected} proxy flag{s.suspected === 1 ? "" : "s"}</span>}
                        </td>
                        <td className="px-4 py-2.5 text-right text-muted-foreground">{s.attended} of {s.decided}</td>
                        <td className={cn("px-4 py-2.5 text-right font-mono", low && "font-medium text-proxy")}>{s.pct === null ? "—" : `${s.pct}%`}</td>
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
