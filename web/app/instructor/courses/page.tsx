import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel } from "@/components/stat";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { attendancePct, type RecordLike } from "@/lib/attendance/status";
import { getGlobalSettings } from "@/lib/queries/today";
import { WEEKDAYS, hm } from "@/lib/admin/queries";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "My courses" };

type Row = {
  id: string; code: string; name: string;
  enrollments: { count: number }[];
  timetable_slots: { weekday: number; start_time: string; end_time: string; rooms: { name: string } | null }[];
  class_sessions: { closed_at: string | null; attendance_records: RecordLike[] }[];
};

export default async function InstructorCourses() {
  const me = await requireRole("instructor");
  const db = await getServerSupabase();
  const [res, settings] = await Promise.all([
    db.from("courses")
      .select("id, code, name, enrollments(count), timetable_slots(weekday, start_time, end_time, rooms(name)), class_sessions(closed_at, attendance_records(final_status, override_status))")
      .eq("instructor_id", me.id)
      .order("code"),
    getGlobalSettings(db),
  ]);
  if (res.error) throw new Error(res.error.message);
  const rows = (res.data ?? []) as unknown as Row[];

  return (
    <>
      <PageHeader title="My courses" description="Attendance per course. Open a course for its sessions, its students and the CSV export." />
      <Panel title={`${rows.length} course${rows.length === 1 ? "" : "s"}`}>
        {rows.length === 0 ? <Empty>No course is assigned to you yet. The admin assigns instructors to courses.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2 font-normal">Course</th>
                  <th className="px-4 py-2 font-normal">Timetable</th>
                  <th className="px-4 py-2 text-right font-normal">Students</th>
                  <th className="px-4 py-2 text-right font-normal">Sessions</th>
                  <th className="px-4 py-2 text-right font-normal">Attendance</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const closed = c.class_sessions.filter((s) => s.closed_at);
                  const pct = attendancePct(closed.flatMap((s) => s.attendance_records));
                  return (
                    <tr key={c.id} className="border-t border-border/70">
                      <td className="px-4 py-3">
                        <span className="font-mono text-xs text-muted-foreground">{c.code}</span>{" "}
                        <Link href={`/instructor/courses/${c.id}`} className="font-medium underline-offset-4 hover:underline">{c.name}</Link>
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        {c.timetable_slots.length === 0 ? "Not on the timetable" : [...c.timetable_slots].sort((a, b) => a.weekday - b.weekday).map((s) => (
                          <div key={`${s.weekday}${s.start_time}`} className="whitespace-nowrap">{WEEKDAYS[s.weekday]} {hm(s.start_time)}–{hm(s.end_time)}{s.rooms ? ` · ${s.rooms.name}` : ""}</div>
                        ))}
                      </td>
                      <td className="px-4 py-3 text-right nums">{c.enrollments[0]?.count ?? 0}</td>
                      <td className="px-4 py-3 text-right nums">{closed.length}</td>
                      <td className={cn("px-4 py-3 text-right font-mono nums", pct !== null && pct < settings.attendance_warning_pct && "text-proxy")}>{pct === null ? "—" : `${pct}%`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
