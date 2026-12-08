import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, format, parseISO } from "date-fns";
import { countsAsAttended, effectiveStatus } from "@/lib/attendance/status";
import { kigaliDate, kigaliToUtc, kigaliWeekday } from "@/lib/time";
import { avg, pct, pctText, sessionsInRange, thresholds, type Range, type Report, type SessionRow } from "./common";

const closedOnly = (ss: SessionRow[]) => ss.filter((s) => s.closed_at);

// ---------------------------------------------------------------- per course

export async function courseReport(db: SupabaseClient, r: Range): Promise<Report> {
  const [sessions, courses, limitFor] = await Promise.all([
    sessionsInRange(db, r),
    db.from("courses").select("id, code, name, active, instructors(profiles(full_name)), enrollments(count)").order("code"),
    thresholds(db),
  ]);
  if (courses.error) throw new Error(courses.error.message);
  const closed = closedOnly(sessions);

  type C = { id: string; code: string; name: string; active: boolean; instructors: { profiles: { full_name: string } | null } | null; enrollments: { count: number }[] };
  const rows = ((courses.data ?? []) as unknown as C[]).map((c) => {
    const mine = closed.filter((s) => s.course_id === c.id);
    const recs = mine.flatMap((s) => s.attendance_records);
    const decided = recs.filter((x) => effectiveStatus(x) !== null);
    const attended = decided.filter((x) => countsAsAttended(effectiveStatus(x)));
    const late = decided.filter((x) => effectiveStatus(x) === "late").length;
    const byStudent = new Map<string, { a: number; d: number }>();
    for (const x of decided) {
      const e = byStudent.get(x.student_id) ?? { a: 0, d: 0 };
      e.d++;
      if (countsAsAttended(effectiveStatus(x))) e.a++;
      byStudent.set(x.student_id, e);
    }
    const limit = limitFor(c.id);
    const below = [...byStudent.values()].filter((e) => (pct(e.a, e.d) ?? 100) < limit).length;
    return {
      cells: [c.code, c.name, c.instructors?.profiles?.full_name ?? "—", c.enrollments[0]?.count ?? 0, mine.length, pctText(pct(attended.length, decided.length)), pctText(pct(late, attended.length)), below, recs.filter((x) => x.suspected_proxy).length],
      sessions: mine.length, attended: attended.length, decided: decided.length,
    };
  });
  const tot = rows.reduce((a, x) => ({ s: a.s + x.sessions, at: a.at + x.attended, d: a.d + x.decided }), { s: 0, at: 0, d: 0 });

  return {
    kind: "courses",
    title: "Attendance per course",
    description: "Closed sessions in the period. Present and late count as attended; absent, no check-out and unresolved suspected proxies do not (manual adjustments applied).",
    summary: [["Period", r.label], ["Sessions held", String(tot.s)], ["Overall attendance", pctText(pct(tot.at, tot.d))], ["Student records", String(tot.d)]],
    tables: [{
      title: "Courses",
      columns: ["Code", "Course", "Instructor", "Enrolled", "Sessions", "Attendance", "Late (of attended)", "Students below threshold", "Suspected proxies"],
      rows: rows.map((x) => x.cells),
      numeric: [3, 4, 5, 6, 7, 8],
    }],
  };
}

// ---------------------------------------------------------------- per student

export async function studentReport(db: SupabaseClient, r: Range, onlyBelow = false): Promise<Report> {
  const [sessions, enr, limitFor] = await Promise.all([
    sessionsInRange(db, r),
    db.from("enrollments").select("course_id, student_id, courses(code, name), students(reg_number, programme, profiles(full_name, active))"),
    thresholds(db),
  ]);
  if (enr.error) throw new Error(enr.error.message);
  const closed = closedOnly(sessions);

  type E = { course_id: string; student_id: string; courses: { code: string; name: string } | null; students: { reg_number: string; programme: string | null; profiles: { full_name: string; active: boolean } | null } | null };
  const lines = ((enr.data ?? []) as unknown as E[]).map((e) => {
    const recs = closed.filter((s) => s.course_id === e.course_id).map((s) => s.attendance_records.find((x) => x.student_id === e.student_id)).filter((x) => !!x);
    const decided = recs.filter((x) => effectiveStatus(x) !== null);
    const attended = decided.filter((x) => countsAsAttended(effectiveStatus(x))).length;
    const p = pct(attended, decided.length);
    const limit = limitFor(e.course_id);
    return {
      below: p !== null && p < limit,
      p,
      cells: [
        e.students?.reg_number ?? "", e.students?.profiles?.full_name ?? "", e.courses ? `${e.courses.code} ${e.courses.name}` : "",
        decided.length, attended, decided.filter((x) => effectiveStatus(x) === "late").length,
        decided.filter((x) => effectiveStatus(x) === "absent").length, decided.filter((x) => effectiveStatus(x) === "no_checkout").length,
        recs.filter((x) => x.suspected_proxy).length, pctText(p), p !== null && p < limit ? `below ${limit}%` : "",
      ],
    };
  })
    .filter((x) => !onlyBelow || x.below)
    .sort((a, b) => (a.p ?? 101) - (b.p ?? 101) || String(a.cells[1]).localeCompare(String(b.cells[1])));

  const students = new Set(lines.map((l) => l.cells[0]));
  const warned = new Set(lines.filter((l) => l.below).map((l) => l.cells[0]));
  return {
    kind: "students",
    title: onlyBelow ? "Students below the attendance threshold" : "Attendance per student",
    description: "One line per student and course, lowest attendance first. The warning threshold is the course's (or the global) setting.",
    summary: [["Period", r.label], ["Students", String(students.size)], ["With a warning", String(warned.size)]],
    tables: [{
      title: "Students",
      columns: ["Reg number", "Student", "Course", "Sessions", "Attended", "Late", "Absent", "No check-out", "Suspected proxy", "Attendance", "Warning"],
      rows: lines.map((l) => l.cells),
      numeric: [3, 4, 5, 6, 7, 8, 9],
    }],
  };
}

// ---------------------------------------------------------------- instructors

/** Timetabled classes between from and to whose end has passed (they should have been held). */
async function scheduledClasses(db: SupabaseClient, r: Range, now: Date) {
  const { data, error } = await db.from("timetable_slots").select("id, course_id, weekday, start_time, end_time, valid_from, valid_to");
  if (error) throw new Error(error.message);
  const out: { slotId: string; courseId: string; date: string; minutes: number }[] = [];
  const last = r.to < kigaliDate(now) ? r.to : kigaliDate(now);
  for (let d = r.from; d <= last; d = format(addDays(parseISO(d), 1), "yyyy-MM-dd")) {
    const wd = kigaliWeekday(kigaliToUtc(d, "12:00"));
    for (const s of data ?? []) {
      if (s.weekday !== wd || (s.valid_from && s.valid_from > d) || (s.valid_to && s.valid_to < d)) continue;
      if (kigaliToUtc(d, s.end_time).getTime() > now.getTime()) continue;
      out.push({ slotId: s.id, courseId: s.course_id, date: d, minutes: (kigaliToUtc(d, s.end_time).getTime() - kigaliToUtc(d, s.start_time).getTime()) / 60_000 });
    }
  }
  return out;
}

export async function instructorReport(db: SupabaseClient, r: Range, now = new Date()): Promise<Report> {
  const [sessions, instructors, courses, scheduled] = await Promise.all([
    sessionsInRange(db, r),
    db.from("instructors").select("profile_id, staff_number, profiles(full_name)"),
    db.from("courses").select("id, instructor_id"),
    scheduledClasses(db, r, now),
  ]);
  for (const x of [instructors, courses]) if (x.error) throw new Error(x.error.message);
  const courseOwner = new Map((courses.data ?? []).map((c) => [c.id, c.instructor_id as string | null]));
  const hours = (ms: number) => Math.round((ms / 3_600_000) * 10) / 10;

  type I = { profile_id: string; staff_number: string; profiles: { full_name: string } | null };
  const rows = ((instructors.data ?? []) as unknown as I[]).map((i) => {
    const mine = sessions.filter((s) => s.courses?.instructor_id === i.profile_id && s.opened_at);
    const due = scheduled.filter((s) => courseOwner.get(s.courseId) === i.profile_id);
    const held = new Set(mine.map((s) => `${s.timetable_slot_id}/${s.session_date}`));
    const missed = due.filter((s) => !held.has(`${s.slotId}/${s.date}`)).length;
    const late = mine.filter((s) => s.flags?.instructor_late);
    const closed = mine.filter((s) => s.closed_at);
    const taughtMs = closed.reduce((a, s) => a + Math.max(0, new Date(s.closed_at!).getTime() - new Date(s.opened_at!).getTime()), 0);
    const plannedMs = closed.reduce((a, s) => a + (new Date(s.scheduled_end).getTime() - new Date(s.scheduled_start).getTime()), 0);
    const avgLate = avg(late.map((s) => s.flags?.late_by_min ?? 0));
    return [
      i.staff_number, i.profiles?.full_name ?? "", due.length, mine.length, missed, late.length, avgLate === null ? "—" : `${Math.round(avgLate)} min`,
      closed.filter((s) => s.flags?.early_end).length, closed.filter((s) => s.closed_by === "system").length,
      hours(taughtMs), hours(plannedMs), pctText(pct(taughtMs, plannedMs)),
    ];
  });

  return {
    kind: "instructors",
    title: "Instructor punctuality and teaching hours",
    description: "Opened late = after start + the late-alert setting. Ended early = closed before the minimum teaching share. Auto-closed = never closed on the reader. Teaching time runs from opening to closing.",
    summary: [
      ["Period", r.label],
      ["Classes due", String(scheduled.length)],
      ["Held", String(rows.reduce((a, x) => a + Number(x[3]), 0))],
      ["Not held", String(rows.reduce((a, x) => a + Number(x[4]), 0))],
      ["Opened late", String(rows.reduce((a, x) => a + Number(x[5]), 0))],
    ],
    tables: [{
      title: "Instructors",
      columns: ["Staff no.", "Instructor", "Classes due", "Held", "Not held", "Opened late", "Average lateness", "Ended early", "Auto-closed", "Hours taught", "Hours scheduled", "Taught share"],
      rows,
      numeric: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    }],
    notes: ["Classes due counts timetabled classes whose end time has passed; today's later classes are not counted yet."],
  };
}
