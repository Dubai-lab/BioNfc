import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { kigaliDate, kigaliToUtc, kigaliWeekday } from "@/lib/time";
import type { Attendance, Person, PendingVerification, Session, Settings, Slot, VerifyReason, World } from "@/lib/attendance/types";
import { DEFAULT_SETTINGS } from "@/lib/attendance/types";

const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

const must = <T,>(label: string, r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${label}: ${r.error.message}`);
  return r.data as T;
};

interface SessionRow {
  id: string; timetable_slot_id: string | null; course_id: string; scheduled_start: string; scheduled_end: string;
  opened_at: string | null; opened_by: string | null; checkout_from: string | null; high_security: boolean;
  closed_at: string | null; closed_by: Session["closedBy"]; flags: Session["flags"];
  courses: { code: string; name: string; instructor_id: string | null } | null;
}

export const sessionFromRow = (r: SessionRow): Session => ({
  id: r.id, slotId: r.timetable_slot_id, courseId: r.course_id,
  courseCode: r.courses?.code ?? "", courseName: r.courses?.name ?? "", instructorId: r.courses?.instructor_id ?? null,
  scheduledStart: new Date(r.scheduled_start), scheduledEnd: new Date(r.scheduled_end),
  openedAt: new Date(r.opened_at ?? r.scheduled_start), openedBy: r.opened_by,
  checkoutFrom: r.checkout_from ? new Date(r.checkout_from) : null, highSecurity: r.high_security,
  closedAt: r.closed_at ? new Date(r.closed_at) : null, closedBy: r.closed_by, flags: r.flags ?? {},
});

const SESSION_COLS =
  "id, timetable_slot_id, course_id, scheduled_start, scheduled_end, opened_at, opened_by, checkout_from, high_security, closed_at, closed_by, flags, courses(code, name, instructor_id)";

/** Global settings + per-course overrides, in the engine's shape. */
function settingsFrom(rows: (Partial<Record<keyof Settings, number | null>> & { course_id: string | null })[]) {
  const global = { ...DEFAULT_SETTINGS };
  const courseSettings: Record<string, Partial<Settings>> = {};
  for (const r of rows) {
    const vals: Partial<Settings> = {};
    for (const k of SETTING_KEYS) if (typeof r[k] === "number") vals[k] = r[k] as number;
    if (r.course_id) courseSettings[r.course_id] = vals;
    else Object.assign(global, vals);
  }
  return { global, courseSettings };
}

/**
 * Snapshot of one classroom for the rules engine, as of `at` (Kigali day of `at`).
 * Two round trips: the independent queries run in parallel.
 */
export async function loadWorld(db: SupabaseClient, device: { id: string; roomId: string | null }, at: Date): Promise<World> {
  const date = kigaliDate(at);
  const weekday = kigaliWeekday(at);
  const room = device.roomId ?? "00000000-0000-0000-0000-000000000000";

  const [settingsR, slotsR, sessionsR, tapsR, flagsR, pendingR, enrolR, attR] = await Promise.all([
    db.from("settings").select("*"),
    db
      .from("timetable_slots")
      .select("id, course_id, start_time, end_time, valid_from, valid_to, courses!inner(code, name, instructor_id, active)")
      .eq("room_id", room)
      .eq("weekday", weekday),
    db.from("class_sessions").select(SESSION_COLS).eq("room_id", room).or(`session_date.eq.${date},status.eq.open`),
    db
      .from("scan_events")
      .select("credential_value, received_at")
      .eq("device_id", device.id)
      .eq("credential_type", "card")
      .in("result", ["CHECKED_IN", "CHECKED_OUT", "VERIFY_REQUIRED"])
      .gte("received_at", new Date(at.getTime() - 60_000).toISOString())
      .lte("received_at", at.toISOString()),
    db.from("card_flags").select("card_uid, profile_id, remaining_sessions").gt("remaining_sessions", 0),
    db
      .from("pending_verifications")
      .select("id, token, session_id, expected_profile_id, card_uid, scan_kind, scan_at, check_in_status, reasons, expires_at, resolved, profiles:expected_profile_id(full_name)")
      .eq("device_id", device.id)
      .eq("resolved", false),
    // students of every course taught in this room
    db
      .from("enrollments")
      .select("course_id, student_id, courses!inner(timetable_slots!inner(room_id))")
      .eq("courses.timetable_slots.room_id", room),
    // attendance of today's (and still-open) sessions in this room
    db
      .from("attendance_records")
      .select("session_id, student_id, check_in_at, check_in_status, check_in_method, check_in_verification, check_out_at, check_out_method, check_out_verification, suspected_proxy, proxy_review, final_status, class_sessions!inner(room_id, session_date, status)")
      .eq("class_sessions.room_id", room)
      .or(`session_date.eq.${date},status.eq.open`, { referencedTable: "class_sessions" }),
  ]);

  const { global, courseSettings } = settingsFrom(must("settings", settingsR));

  type SlotRow = { id: string; course_id: string; start_time: string; end_time: string; valid_from: string | null; valid_to: string | null; courses: { code: string; name: string; instructor_id: string | null; active: boolean } };
  const slots: Slot[] = (must("slots", slotsR) as unknown as SlotRow[])
    .filter((s) => s.courses.active && (!s.valid_from || s.valid_from <= date) && (!s.valid_to || s.valid_to >= date))
    .map((s) => ({
      id: s.id, courseId: s.course_id, courseCode: s.courses.code, courseName: s.courses.name, instructorId: s.courses.instructor_id,
      start: kigaliToUtc(date, s.start_time), end: kigaliToUtc(date, s.end_time),
    }));

  const sessions = (must("sessions", sessionsR) as unknown as SessionRow[]).map(sessionFromRow);

  type AttRow = {
    session_id: string; student_id: string; check_in_at: string | null; check_in_status: Attendance["checkInStatus"]; check_in_method: Attendance["checkInMethod"];
    check_in_verification: Attendance["checkInVerification"]; check_out_at: string | null; check_out_method: Attendance["checkOutMethod"];
    check_out_verification: Attendance["checkOutVerification"]; suspected_proxy: boolean; proxy_review: Attendance["proxyReview"]; final_status: Attendance["finalStatus"];
  };
  const attendance: Attendance[] = (must("attendance", attR) as AttRow[]).map((a) => ({
    sessionId: a.session_id, studentId: a.student_id,
    checkInAt: a.check_in_at ? new Date(a.check_in_at) : null, checkInStatus: a.check_in_status, checkInMethod: a.check_in_method, checkInVerification: a.check_in_verification,
    checkOutAt: a.check_out_at ? new Date(a.check_out_at) : null, checkOutMethod: a.check_out_method, checkOutVerification: a.check_out_verification,
    suspectedProxy: a.suspected_proxy, proxyReview: a.proxy_review, finalStatus: a.final_status,
  }));

  type PendRow = { id: string; token: string; session_id: string; expected_profile_id: string; card_uid: string; scan_kind: "check_in" | "check_out"; scan_at: string; check_in_status: PendingVerification["checkInStatus"]; reasons: string[]; expires_at: string; resolved: boolean; profiles: { full_name: string } | null };
  const pending: PendingVerification[] = (must("pending", pendingR) as unknown as PendRow[]).map((p) => ({
    id: p.id, token: p.token, sessionId: p.session_id, studentId: p.expected_profile_id, studentName: p.profiles?.full_name ?? "Student",
    cardUid: p.card_uid, kind: p.scan_kind, scanAt: new Date(p.scan_at), checkInStatus: p.check_in_status,
    reasons: p.reasons as VerifyReason[], expiresAt: new Date(p.expires_at), resolved: p.resolved,
  }));

  return {
    deviceId: device.id,
    settings: global,
    courseSettings,
    slots,
    sessions,
    attendance,
    enrollments: dedupe((must("enrollments", enrolR) as { course_id: string; student_id: string }[]).map((e) => ({ courseId: e.course_id, studentId: e.student_id }))),
    recentCardTaps: (must("taps", tapsR) as { credential_value: string; received_at: string }[]).map((t) => ({ cardUid: t.credential_value, at: new Date(t.received_at) })),
    cardFlags: (must("flags", flagsR) as { card_uid: string; profile_id: string | null; remaining_sessions: number }[]).map((f) => ({
      cardUid: f.card_uid, studentId: f.profile_id ?? "", remainingSessions: f.remaining_sessions,
    })),
    pending,
  };
}

const dedupe = (xs: { courseId: string; studentId: string }[]) =>
  [...new Map(xs.map((x) => [`${x.courseId}/${x.studentId}`, x])).values()];

// ---------------------------------------------------------------------------
// people
// ---------------------------------------------------------------------------

type ProfileRow = { id: string; role: Person["role"]; full_name: string; email: string; active: boolean; cards: { uid: string; active: boolean }[] };
const PERSON_COLS = "id, role, full_name, email, active, cards(uid, active)";

const toPerson = (p: ProfileRow): Person & { email: string } => ({
  id: p.id, role: p.role, fullName: p.full_name, active: p.active, email: p.email,
  cardUid: p.cards?.find((c) => c.active)?.uid ?? null,
});

/** Card UID → its owner (only active cards count). */
export async function personByCard(db: SupabaseClient, uid: string) {
  const r = await db.from("cards").select(`profiles!inner(${PERSON_COLS})`).eq("uid", uid).eq("active", true).maybeSingle();
  const p = must("card owner", r)?.profiles as unknown as ProfileRow | undefined;
  return p ? toPerson(p) : null;
}

/** (device, fingerprint slot) → its owner. */
export async function personBySlot(db: SupabaseClient, deviceId: string, slot: number) {
  const r = await db.from("fingerprints").select(`profiles!inner(${PERSON_COLS})`).eq("device_id", deviceId).eq("slot", slot).maybeSingle();
  const p = must("slot owner", r)?.profiles as unknown as ProfileRow | undefined;
  return p ? toPerson(p) : null;
}

export async function peopleByIds(db: SupabaseClient, ids: string[]) {
  if (ids.length === 0) return new Map<string, Person & { email: string }>();
  const rows = must("people", await db.from("profiles").select(PERSON_COLS).in("id", ids)) as unknown as ProfileRow[];
  return new Map(rows.map((r) => [r.id, toPerson(r)]));
}
