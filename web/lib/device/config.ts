import "server-only";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { settingsFor } from "@/lib/attendance/engine";
import { lcdName, shortName } from "@/lib/attendance/lcd";
import { fmtTime } from "@/lib/time";
import type { DeviceCtx } from "./auth";
import { loadWorld } from "./world";

const must = <T,>(label: string, r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${label}: ${r.error.message}`);
  return r.data as T;
};

/**
 * GET /api/device/config — everything the device needs to work offline:
 * settings, today's sessions, the weekly timetable for its room, and the roster
 * (people who may appear at this reader) with card UID and fingerprint slot.
 */
export async function buildConfig(ctx: DeviceCtx) {
  const db = getAdminSupabase();
  const room = ctx.device.roomId ?? "00000000-0000-0000-0000-000000000000";

  const [world, slotsR, experimentR] = await Promise.all([
    loadWorld(db, ctx.device, ctx.now),
    db
      .from("timetable_slots")
      .select("id, weekday, start_time, end_time, valid_from, valid_to, course_id, courses!inner(code, name, instructor_id, active)")
      .eq("room_id", room)
      .order("weekday")
      .order("start_time"),
    db.from("experiment_runs").select("id, name, verify_rate_pct, session_id").eq("status", "active").maybeSingle(),
  ]);

  type SlotRow = { id: string; weekday: number; start_time: string; end_time: string; valid_from: string | null; valid_to: string | null; course_id: string; courses: { code: string; name: string; instructor_id: string | null; active: boolean } };
  const slots = (must("timetable", slotsR) as unknown as SlotRow[]).filter((s) => s.courses.active);
  const courseIds = [...new Set(slots.map((s) => s.course_id))];

  const enrolR = courseIds.length
    ? await db.from("enrollments").select("course_id, student_id").in("course_id", courseIds)
    : { data: [], error: null };
  const enrollments = must("enrollments", enrolR) as { course_id: string; student_id: string }[];

  const instructorIds = [...new Set(slots.map((s) => s.courses.instructor_id).filter((x): x is string => !!x))];
  const studentIds = [...new Set(enrollments.map((e) => e.student_id))];

  const [profilesR, adminsR, fpR] = await Promise.all([
    db.from("profiles").select("id, role, full_name, active, cards(uid, active)").in("id", [...instructorIds, ...studentIds].length ? [...instructorIds, ...studentIds] : ["00000000-0000-0000-0000-000000000000"]),
    db.from("profiles").select("id, role, full_name, active, cards(uid, active)").eq("role", "admin").eq("active", true),
    db.from("fingerprints").select("slot, profile_id").eq("device_id", ctx.device.id),
  ]);
  type P = { id: string; role: string; full_name: string; active: boolean; cards: { uid: string; active: boolean }[] };
  const people = new Map<string, P>();
  for (const p of [...(must("profiles", profilesR) as P[]), ...(must("admins", adminsR) as P[])]) people.set(p.id, p);
  const slotOf = new Map((must("fingerprints", fpR) as { slot: number; profile_id: string }[]).map((f) => [f.profile_id, f.slot]));
  const codeOf = new Map(slots.map((s) => [s.course_id, s.courses.code]));

  const roster = [...people.values()]
    .filter((p) => p.active)
    .map((p) => ({
      person_id: p.id,
      name_short: shortName(p.full_name),
      name_lcd: lcdName(p.full_name),
      role: p.role,
      card_uid: p.cards?.find((c) => c.active)?.uid ?? null,
      fp_slot: slotOf.get(p.id) ?? null,
      course_codes:
        p.role === "student"
          ? enrollments.filter((e) => e.student_id === p.id).map((e) => codeOf.get(e.course_id)!).filter(Boolean)
          : p.role === "instructor"
            ? slots.filter((s) => s.courses.instructor_id === p.id).map((s) => s.courses.code).filter((c, i, a) => a.indexOf(c) === i)
            : [],
    }))
    .sort((a, b) => a.role.localeCompare(b.role) || a.name_lcd.localeCompare(b.name_lcd));

  const experiment = must("experiment", experimentR) as { id: string; name: string; verify_rate_pct: number; session_id: string | null } | null;

  return {
    device: { id: ctx.device.id, name: ctx.device.name, room: ctx.device.roomName, fp_capacity: ctx.device.fpCapacity },
    roster_version: ctx.device.rosterVersion,
    settings: world.settings,
    course_settings: Object.fromEntries(courseIds.map((id) => [codeOf.get(id)!, settingsFor(world, id)])),
    today: world.slots.map((s) => {
      const session = world.sessions.find((x) => x.slotId === s.id);
      return {
        slot_id: s.id, course_code: s.courseCode, course_name: s.courseName, instructor_id: s.instructorId,
        start: s.start.toISOString(), end: s.end.toISOString(), start_local: fmtTime(s.start), end_local: fmtTime(s.end),
        session: session
          ? {
              id: session.id, status: session.closedAt ? "closed" : "open", opened_at: session.openedAt.toISOString(),
              checkout_from: (session.checkoutFrom ?? session.scheduledEnd).toISOString(), high_security: session.highSecurity,
              closed_at: session.closedAt?.toISOString() ?? null,
            }
          : null,
      };
    }),
    timetable: slots.map((s) => ({
      slot_id: s.id, weekday: s.weekday, start_local: s.start_time.slice(0, 5), end_local: s.end_time.slice(0, 5),
      valid_from: s.valid_from, valid_to: s.valid_to, course_code: s.courses.code, course_name: s.courses.name, instructor_id: s.courses.instructor_id,
    })),
    roster,
    flagged_cards: world.cardFlags.map((f) => ({ card_uid: f.cardUid, remaining_sessions: f.remainingSessions })),
    experiment: experiment ? { id: experiment.id, name: experiment.name, verify_rate_pct: experiment.verify_rate_pct } : null,
  };
}
