import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sessionWindows } from "@/lib/attendance/engine";
import { effectiveStatus, type FinalStatus } from "@/lib/attendance/status";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/attendance/types";

export type Verification = "not_required" | "passed" | "failed" | "timeout" | null;

export interface SessionRecord {
  id: string;
  check_in_at: string | null;
  check_in_status: "on_time" | "late" | null;
  check_in_method: "card" | "fingerprint" | null;
  check_in_verification: Verification;
  check_out_at: string | null;
  check_out_method: "card" | "fingerprint" | null;
  check_out_verification: Verification;
  suspected_proxy: boolean;
  proxy_review: "pending" | "confirmed" | "cleared" | null;
  proxy_review_note: string | null;
  final_status: FinalStatus | null;
  override_status: FinalStatus | null;
  override_reason: string | null;
}

/** What one student's line shows: live while the class is open, final once it is closed. */
export type LiveState = "in_on_time" | "in_late" | "checked_out" | "suspected" | "missing";

export interface SessionStudent {
  studentId: string;
  name: string;
  regNumber: string;
  enrolled: boolean;
  record: SessionRecord | null;
  live: LiveState;
  final: FinalStatus | null;
}

export interface SessionData {
  id: string;
  courseId: string;
  code: string;
  name: string;
  instructorId: string | null;
  instructor: string | null;
  room: string | null;
  date: string;
  scheduledStart: Date;
  scheduledEnd: Date;
  openedAt: Date | null;
  checkoutFrom: Date | null;
  highSecurity: boolean;
  closedAt: Date | null;
  closedBy: "instructor" | "system" | "admin" | null;
  flags: { teaching_pct?: number; early_end?: boolean; auto_closed?: boolean; instructor_late?: boolean; late_by_min?: number };
  /** Kigali instants used for the hints next to the controls. */
  windows: { onTimeUntil: Date; checkinUntil: Date; checkoutFrom: Date; checkoutUntil: Date };
  students: SessionStudent[];
  counts: { expected: number; onTime: number; late: number; missing: number; suspected: number; checkedOut: number };
  scans: { id: string; at: string; name: string | null; result: string; reason: string | null; credential: string | null }[];
}

const REC_COLS =
  "id, student_id, check_in_at, check_in_status, check_in_method, check_in_verification, check_out_at, check_out_method, check_out_verification, suspected_proxy, proxy_review, proxy_review_note, final_status, override_status, override_reason";

/** One class session with its students. `db` is the caller's RLS client, so it returns null when the caller may not see it. */
export async function getSessionData(db: SupabaseClient, sessionId: string): Promise<SessionData | null> {
  const { data: s, error } = await db
    .from("class_sessions")
    .select("id, course_id, session_date, scheduled_start, scheduled_end, opened_at, checkout_from, high_security, closed_at, closed_by, flags, rooms(name), courses(code, name, instructor_id, instructors(profiles(full_name)))")
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) return null;

  const [enr, recs, scans, settings] = await Promise.all([
    db.from("enrollments").select("student_id, students(reg_number, profiles(full_name))").eq("course_id", s.course_id),
    db.from("attendance_records").select(`${REC_COLS}, students(reg_number, profiles(full_name))`).eq("session_id", sessionId),
    db.from("scan_events").select("id, received_at, device_time, result, reason, credential_type, profiles(full_name)").eq("session_id", sessionId).order("received_at", { ascending: false }).limit(25),
    db.from("settings").select("*").or(`course_id.is.null,course_id.eq.${s.course_id}`),
  ]);
  for (const r of [enr, recs, scans, settings]) if (r.error) throw new Error(r.error.message);

  type Who = { reg_number: string; profiles: { full_name: string } | null } | null;
  const byStudent = new Map<string, SessionStudent>();
  for (const e of (enr.data ?? []) as unknown as { student_id: string; students: Who }[]) {
    byStudent.set(e.student_id, { studentId: e.student_id, name: e.students?.profiles?.full_name ?? "Student", regNumber: e.students?.reg_number ?? "", enrolled: true, record: null, live: "missing", final: null });
  }
  for (const r of (recs.data ?? []) as unknown as (SessionRecord & { student_id: string; students: Who })[]) {
    const { students, student_id, ...record } = r;
    const row = byStudent.get(student_id) ?? { studentId: student_id, name: students?.profiles?.full_name ?? "Student", regNumber: students?.reg_number ?? "", enrolled: false, record: null, live: "missing" as LiveState, final: null };
    row.record = record;
    row.live = record.suspected_proxy && record.proxy_review !== "cleared" ? "suspected"
      : record.check_out_at ? "checked_out"
      : record.check_in_at ? (record.check_in_status === "late" ? "in_late" : "in_on_time")
      : "missing";
    row.final = effectiveStatus(record);
    byStudent.set(student_id, row);
  }
  const students = [...byStudent.values()].sort((a, b) => a.name.localeCompare(b.name));

  const merged: Settings = { ...DEFAULT_SETTINGS };
  const rows = (settings.data ?? []) as (Record<string, unknown> & { course_id: string | null })[];
  for (const row of [rows.find((x) => x.course_id === null), rows.find((x) => x.course_id === s.course_id)]) {
    if (!row) continue;
    for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) if (typeof row[k] === "number") merged[k] = row[k] as number;
  }
  const scheduledStart = new Date(s.scheduled_start);
  const scheduledEnd = new Date(s.scheduled_end);
  const closedAt = s.closed_at ? new Date(s.closed_at) : null;
  const checkoutFrom = s.checkout_from ? new Date(s.checkout_from) : null;
  const w = sessionWindows({ scheduledStart, scheduledEnd, checkoutFrom, closedAt }, merged);

  const course = s.courses as unknown as { code: string; name: string; instructor_id: string | null; instructors: { profiles: { full_name: string } | null } | null } | null;
  const inClass = students.filter((x) => x.enrolled || x.record?.check_in_at);
  return {
    id: s.id,
    courseId: s.course_id,
    code: course?.code ?? "",
    name: course?.name ?? "",
    instructorId: course?.instructor_id ?? null,
    instructor: course?.instructors?.profiles?.full_name ?? null,
    room: (s.rooms as unknown as { name: string } | null)?.name ?? null,
    date: s.session_date,
    scheduledStart,
    scheduledEnd,
    openedAt: s.opened_at ? new Date(s.opened_at) : null,
    checkoutFrom,
    highSecurity: s.high_security,
    closedAt,
    closedBy: s.closed_by,
    flags: (s.flags ?? {}) as SessionData["flags"],
    windows: { onTimeUntil: new Date(w.onTimeUntil), checkinUntil: new Date(w.lateUntil), checkoutFrom: new Date(w.checkoutFrom), checkoutUntil: new Date(w.checkoutUntil) },
    students,
    counts: {
      expected: inClass.length,
      onTime: inClass.filter((x) => x.record?.check_in_status === "on_time" && x.live !== "suspected").length,
      late: inClass.filter((x) => x.record?.check_in_status === "late" && x.live !== "suspected").length,
      missing: inClass.filter((x) => x.live === "missing").length,
      suspected: inClass.filter((x) => x.live === "suspected").length,
      checkedOut: inClass.filter((x) => x.live === "checked_out").length,
    },
    scans: ((scans.data ?? []) as unknown as { id: string; received_at: string; device_time: string | null; result: string; reason: string | null; credential_type: string | null; profiles: { full_name: string } | null }[]).map((x) => ({
      id: x.id, at: x.device_time ?? x.received_at, name: x.profiles?.full_name ?? null, result: x.result, reason: x.reason, credential: x.credential_type,
    })),
  };
}
