import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { attendancePct, countsAsAttended, effectiveStatus, type FinalStatus } from "@/lib/attendance/status";

export interface CourseSessionRow {
  id: string;
  date: string;
  scheduledStart: string;
  openedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  status: string;
  flags: { teaching_pct?: number; early_end?: boolean; auto_closed?: boolean; instructor_late?: boolean; late_by_min?: number };
  counts: Record<FinalStatus, number>;
  pendingReviews: number;
}

export interface CourseStudentRow {
  studentId: string;
  name: string;
  regNumber: string;
  attended: number;
  decided: number;
  pct: number | null;
  suspected: number;
  /** final status per session id (only closed sessions) */
  bySession: Record<string, FinalStatus | null>;
}

export interface CourseReport {
  course: { id: string; code: string; name: string; instructor: string | null };
  threshold: number;
  sessions: CourseSessionRow[];
  students: CourseStudentRow[];
  overallPct: number | null;
}

type Rec = { student_id: string; final_status: FinalStatus | null; override_status: FinalStatus | null; suspected_proxy: boolean; proxy_review: "pending" | "confirmed" | "cleared" | null };

/** Every session and every student of one course. RLS decides: an instructor only gets their own courses. */
export async function getCourseReport(db: SupabaseClient, courseId: string): Promise<CourseReport | null> {
  const { data: c, error } = await db.from("courses").select("id, code, name, instructors(profiles(full_name))").eq("id", courseId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!c) return null;

  const [sessions, enr, settings] = await Promise.all([
    db.from("class_sessions")
      .select("id, session_date, scheduled_start, opened_at, closed_at, closed_by, status, flags, attendance_records(student_id, final_status, override_status, suspected_proxy, proxy_review)")
      .eq("course_id", courseId)
      .order("scheduled_start", { ascending: false }),
    db.from("enrollments").select("student_id, students(reg_number, profiles(full_name))").eq("course_id", courseId),
    db.from("settings").select("course_id, attendance_warning_pct").or(`course_id.is.null,course_id.eq.${courseId}`),
  ]);
  for (const r of [sessions, enr, settings]) if (r.error) throw new Error(r.error.message);

  const threshold =
    (settings.data ?? []).find((s) => s.course_id === courseId)?.attendance_warning_pct ??
    (settings.data ?? []).find((s) => s.course_id === null)?.attendance_warning_pct ?? 75;

  const raw = (sessions.data ?? []) as unknown as {
    id: string; session_date: string; scheduled_start: string; opened_at: string | null; closed_at: string | null; closed_by: string | null;
    status: string; flags: CourseSessionRow["flags"] | null; attendance_records: Rec[];
  }[];

  const zero = (): Record<FinalStatus, number> => ({ present: 0, late: 0, no_checkout: 0, suspected_proxy: 0, absent: 0 });
  const sessionRows: CourseSessionRow[] = raw.map((s) => {
    const counts = zero();
    if (s.closed_at) for (const r of s.attendance_records) { const st = effectiveStatus(r); if (st) counts[st]++; }
    return {
      id: s.id, date: s.session_date, scheduledStart: s.scheduled_start, openedAt: s.opened_at, closedAt: s.closed_at, closedBy: s.closed_by,
      status: s.status, flags: s.flags ?? {}, counts,
      pendingReviews: s.attendance_records.filter((r) => r.suspected_proxy && r.proxy_review === "pending").length,
    };
  });

  const closed = raw.filter((s) => s.closed_at);
  type Who = { reg_number: string; profiles: { full_name: string } | null } | null;
  const enrolled = (enr.data ?? []) as unknown as { student_id: string; students: Who }[];
  const students: CourseStudentRow[] = enrolled.map((e) => {
    const mine = closed.map((s) => ({ sid: s.id, r: s.attendance_records.find((r) => r.student_id === e.student_id) ?? null }));
    const records = mine.filter((m) => m.r).map((m) => m.r!) as Rec[];
    const decided = records.filter((r) => effectiveStatus(r) !== null);
    return {
      studentId: e.student_id,
      name: e.students?.profiles?.full_name ?? "Student",
      regNumber: e.students?.reg_number ?? "",
      attended: decided.filter((r) => countsAsAttended(effectiveStatus(r))).length,
      decided: decided.length,
      pct: attendancePct(records),
      suspected: records.filter((r) => r.suspected_proxy).length,
      bySession: Object.fromEntries(mine.map((m) => [m.sid, m.r ? effectiveStatus(m.r) : null])),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));

  const allRecords = closed.flatMap((s) => s.attendance_records);
  return {
    course: { id: c.id, code: c.code, name: c.name, instructor: (c.instructors as unknown as { profiles: { full_name: string } | null } | null)?.profiles?.full_name ?? null },
    threshold,
    sessions: sessionRows,
    students,
    overallPct: attendancePct(allRecords),
  };
}
