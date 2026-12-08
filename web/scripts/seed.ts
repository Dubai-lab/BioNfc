/**
 * Demo data: one admin, one instructor, one student, Room B + its device,
 * four courses, a weekly timetable and two weeks of past sessions with
 * realistic attendance — including suspected proxies, a cleared review,
 * an auto-closed class, an early end and one completed experiment run.
 *
 *   npm run seed            (refuses if non-demo accounts exist)
 *   npm run seed -- --force (wipes everything anyway)
 *
 * The output prints the demo password and the device API key ONCE.
 */
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { addDays, subDays } from "date-fns";
import { readFileSync, writeFileSync } from "node:fs";
import { runSql } from "./lib/management-api";
import { kigaliDate, kigaliToUtc, kigaliWeekday } from "../lib/time";
import { generateDeviceKey } from "../lib/device-key";

config({ path: ".env.local", quiet: true });

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ---------------------------------------------------------------------------
// kept out of the repository: set DEMO_PASSWORD in .env.local
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? "";
if (DEMO_PASSWORD.length < 8) {
  console.error("Set DEMO_PASSWORD (at least 8 characters) in web/.env.local before seeding.");
  process.exit(1);
}
const BASE_EMAIL = (process.env.SMTP_USER ?? "demo@biofrid.test").toLowerCase();
const plus = (tag: string) => {
  const [local, domain] = BASE_EMAIL.split("@");
  return `${local}+${tag}@${domain}`;
};

const PEOPLE = {
  admin: { email: plus("admin"), name: "Grace Uwimana", card: "7C3E0B52", slot: 1 },
  instructor: { email: plus("instructor"), name: "Eric Habimana", card: "4F2A9C11", slot: 2, staff: "STF/014", dept: "Computer Science" },
  student: { email: plus("student"), name: "Jean Mugisha", card: "A1B2C3D4", slot: 3, reg: "2022/BSE/001", programme: "BSc Software Engineering", year: 4 },
} as const;

const COURSES = [
  { code: "101", name: "English" },
  { code: "102", name: "Mathematics" },
  { code: "201", name: "Networking" },
  { code: "202", name: "Databases" },
];

// weekday: 1 = Monday (ISO)
const TIMETABLE: { code: string; weekday: number; start: string; end: string }[] = [
  { code: "101", weekday: 1, start: "08:00", end: "13:00" },
  { code: "102", weekday: 2, start: "08:00", end: "11:00" },
  { code: "201", weekday: 3, start: "08:00", end: "12:00" },
  { code: "202", weekday: 4, start: "08:00", end: "12:00" },
  { code: "102", weekday: 4, start: "14:00", end: "16:00" },
  { code: "101", weekday: 5, start: "14:00", end: "16:00" },
];

// deterministic randomness so every seed looks the same
let rngState = 20261207;
const rand = () => {
  rngState |= 0;
  rngState = (rngState + 0x6d2b79f5) | 0;
  let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const addMin = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
const addSec = (d: Date, s: number) => new Date(d.getTime() + s * 1000);
const iso = (d: Date) => d.toISOString();

async function check<T>(label: string, p: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data;
}

// ---------------------------------------------------------------------------
async function guardAndWipe() {
  const demoEmails = Object.values(PEOPLE).map((p) => p.email);
  const others = await runSql<{ email: string }>(
    `select email from public.profiles where email not in (${demoEmails.map((e) => `'${e}'`).join(",")})`,
  );
  if (others.length > 0 && !process.argv.includes("--force")) {
    throw new Error(`Found ${others.length} non-demo account(s). Re-run with --force to wipe them too.`);
  }

  await runSql(`
    truncate public.audit_log, public.email_outbox, public.alerts, public.experiment_attempts,
             public.scan_events, public.experiment_runs, public.card_flags, public.pending_verifications,
             public.attendance_records, public.class_sessions, public.device_commands, public.fingerprints,
             public.cards, public.timetable_slots, public.enrollments, public.courses, public.device_keys,
             public.devices, public.rooms
      restart identity cascade;
    delete from public.settings where course_id is not null;
    insert into public.settings (course_id, checkin_opens_before_min, on_time_until_min, late_until_min,
      instructor_late_alert_min, min_teaching_pct, checkout_grace_min, attendance_warning_pct,
      verify_rate_pct, verify_timeout_s, rapid_tap_window_s, flagged_verify_sessions, email_proxy_alerts)
    select null, 10, 15, 30, 15, 50, 15, 75, 20, 10, 3, 3, true
    where not exists (select 1 from public.settings where course_id is null);
  `);

  // delete auth users (cascades to profiles / students / instructors)
  const users = await runSql<{ id: string }>(`select id from auth.users`);
  for (const u of users) {
    const { error } = await db.auth.admin.deleteUser(u.id);
    if (error) throw new Error(`delete user: ${error.message}`);
  }
}

async function createUser(role: "admin" | "instructor" | "student", email: string, fullName: string) {
  const { data, error } = await db.auth.admin.createUser({
    email,
    password: DEMO_PASSWORD,
    email_confirm: true,
    app_metadata: { role, must_change_password: false },
    user_metadata: { full_name: fullName },
  });
  if (error || !data.user) throw new Error(`create ${role}: ${error?.message}`);
  return data.user.id;
}

// ---------------------------------------------------------------------------
async function main() {
  console.log("Wiping demo data …");
  await guardAndWipe();

  console.log("Creating accounts …");
  const adminId = await createUser("admin", PEOPLE.admin.email, PEOPLE.admin.name);
  const instructorId = await createUser("instructor", PEOPLE.instructor.email, PEOPLE.instructor.name);
  const studentId = await createUser("student", PEOPLE.student.email, PEOPLE.student.name);
  await check("phones", db.from("profiles").update({ phone: "+250 788 000 000" }).eq("id", studentId));

  await check("instructor row", db.from("instructors").insert({ profile_id: instructorId, staff_number: PEOPLE.instructor.staff, department: PEOPLE.instructor.dept }, { defaultToNull: false }));
  await check("student row", db.from("students").insert({
    profile_id: studentId, reg_number: PEOPLE.student.reg, programme: PEOPLE.student.programme, year_of_study: PEOPLE.student.year,
  }, { defaultToNull: false }));

  console.log("Room, device, credentials …");
  const roomId = randomUUID();
  const deviceId = randomUUID();
  await check("room", db.from("rooms").insert({ id: roomId, name: "Room B", building: "Main Block" }, { defaultToNull: false }));
  const deviceKey = generateDeviceKey();
  await check("device", db.from("devices").insert({
    id: deviceId, name: "Room B Device", room_id: roomId, fp_capacity: 162, stored_templates: 3,
    firmware: null, last_seen_at: null, roster_version: 1,
  }, { defaultToNull: false }));
  await check("device key", db.from("device_keys").insert({ device_id: deviceId, key_hash: deviceKey.hash, key_prefix: deviceKey.prefix }, { defaultToNull: false }));

  const people = [
    { id: adminId, ...PEOPLE.admin },
    { id: instructorId, ...PEOPLE.instructor },
    { id: studentId, ...PEOPLE.student },
  ];
  const assignedAt = iso(subDays(new Date(), 30));
  await check("cards", db.from("cards").insert(people.map((p) => ({ uid: p.card, profile_id: p.id, assigned_at: assignedAt })), { defaultToNull: false }));
  await check("fingerprints", db.from("fingerprints").insert(people.map((p) => ({ device_id: deviceId, slot: p.slot, profile_id: p.id, enrolled_at: assignedAt })), { defaultToNull: false }));

  console.log("Courses and timetable …");
  const courseIds: Record<string, string> = {};
  for (const c of COURSES) courseIds[c.code] = randomUUID();
  await check("courses", db.from("courses").insert(COURSES.map((c) => ({ id: courseIds[c.code], code: c.code, name: c.name, instructor_id: instructorId })), { defaultToNull: false }));
  await check("enrollments", db.from("enrollments").insert(COURSES.map((c) => ({ course_id: courseIds[c.code], student_id: studentId })), { defaultToNull: false }));

  const slots = TIMETABLE.map((t) => ({ id: randomUUID(), ...t }));
  await check("timetable", db.from("timetable_slots").insert(slots.map((s) => ({
    id: s.id, course_id: courseIds[s.code], weekday: s.weekday, start_time: s.start, end_time: s.end,
    room_id: roomId, valid_from: "2026-11-02", valid_to: "2027-03-31",
  })), { defaultToNull: false }));

  // ------------------------------------------------------------------ history
  console.log("Two weeks of sessions …");
  const now = new Date();
  const firstDay = subDays(now, 14);
  const sessionPlan: { slot: (typeof slots)[number]; date: string; start: Date; end: Date }[] = [];
  for (let d = firstDay; d <= now; d = addDays(d, 1)) {
    const date = kigaliDate(d);
    for (const s of slots.filter((x) => x.weekday === kigaliWeekday(d))) {
      const start = kigaliToUtc(date, s.start);
      const end = kigaliToUtc(date, s.end);
      if (end.getTime() + 20 * 60_000 < now.getTime()) sessionPlan.push({ slot: s, date, start, end });
    }
  }
  sessionPlan.sort((a, b) => a.start.getTime() - b.start.getTime());

  // What happens to Jean in each session, in order. Cycles if there are more sessions.
  type Outcome = "present" | "present_fp" | "present_verified" | "late" | "no_checkout_override" | "absent" | "proxy_confirmed" | "proxy_cleared" | "proxy_pending" | "no_checkout";
  const OUTCOMES: Outcome[] = [
    "present", "late", "present_verified", "proxy_confirmed", "present", "present_fp", "no_checkout_override",
    "proxy_cleared", "present", "absent", "late", "present", "proxy_pending", "present", "no_checkout",
  ];

  const sessionsRows: Record<string, unknown>[] = [];
  const records: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const alerts: Record<string, unknown>[] = [];
  const audit: Record<string, unknown>[] = [];
  let flaggedRemaining = 0; // sessions left where Jean's card is always verified
  let lastProxyRecord: string | null = null;

  const course = (code: string) => COURSES.find((c) => c.code === code)!;
  const S = PEOPLE.student;

  sessionPlan.forEach((p, idx) => {
    const sessionId = randomUUID();
    const durationMin = (p.end.getTime() - p.start.getTime()) / 60_000;
    const label = `${course(p.slot.code).name} ${p.slot.code}`;
    const flags: Record<string, unknown> = {};

    // instructor behaviour
    let openDelay = between(-4, 7);
    if (idx === 2) openDelay = 22; // instructor late
    const openedAt = addMin(p.start, openDelay);
    let closedAt = addMin(p.end, -between(0, 8));
    let closedBy: "instructor" | "system" = "instructor";
    if (idx === 5) { closedAt = p.end; closedBy = "system"; flags.auto_closed = true; }
    if (idx === 9) {
      closedAt = addMin(openedAt, Math.round(durationMin * 0.4));
      flags.early_end = true;
      flags.teaching_pct = 40;
    }
    if (openDelay > 15) { flags.instructor_late = true; flags.late_by_min = openDelay; }
    const checkoutFrom = idx % 4 === 1 ? addMin(p.end, -30) : p.end; // sometimes set with "*" on the keypad
    const effectiveCheckoutFrom = checkoutFrom > closedAt ? closedAt : checkoutFrom;
    const highSecurity = idx === 6;

    sessionsRows.push({
      id: sessionId, course_id: courseIds[p.slot.code], timetable_slot_id: p.slot.id, room_id: roomId, device_id: deviceId,
      session_date: p.date, scheduled_start: iso(p.start), scheduled_end: iso(p.end),
      opened_at: iso(openedAt), opened_by: instructorId, checkout_from: iso(checkoutFrom), high_security: highSecurity,
      closed_at: iso(closedAt), closed_by: closedBy, closed_by_profile: closedBy === "instructor" ? instructorId : null,
      flags, status: "closed",
    });

    events.push({
      event_id: randomUUID(), device_id: deviceId, kind: "instructor_action", credential_type: "fingerprint",
      credential_value: String(PEOPLE.instructor.slot), profile_id: instructorId, session_id: sessionId,
      device_time: iso(openedAt), received_at: iso(addSec(openedAt, 1)), result: "SESSION_OPENED", duration_ms: between(1800, 2600),
    });
    if (closedBy === "instructor") {
      events.push({
        event_id: randomUUID(), device_id: deviceId, kind: "instructor_action", credential_type: "fingerprint",
        credential_value: String(PEOPLE.instructor.slot), profile_id: instructorId, session_id: sessionId,
        device_time: iso(closedAt), received_at: iso(addSec(closedAt, 1)), result: "SESSION_CLOSED", duration_ms: between(1800, 2600),
      });
    }
    audit.push({ actor_id: instructorId, action: "session.open", entity: "class_session", entity_id: sessionId, after: { opened_at: iso(openedAt) }, at: iso(openedAt) });
    audit.push({
      actor_id: closedBy === "instructor" ? instructorId : null, action: closedBy === "system" ? "session.auto_close" : "session.close",
      entity: "class_session", entity_id: sessionId, after: { closed_at: iso(closedAt), closed_by: closedBy }, at: iso(closedAt),
    });

    if (flags.instructor_late) {
      alerts.push({ type: "instructor_late", session_id: sessionId, course_id: courseIds[p.slot.code], subject_profile_id: instructorId, recipient_id: null,
        message: `${PEOPLE.instructor.name} opened ${label} ${openDelay} min after the scheduled start.`, created_at: iso(addMin(p.start, 15)), read_at: iso(addMin(p.start, 40)) });
    }
    if (flags.auto_closed) {
      for (const r of [null, instructorId]) alerts.push({ type: "auto_closed", session_id: sessionId, course_id: courseIds[p.slot.code], subject_profile_id: instructorId, recipient_id: r,
        message: `${label} was not closed on the reader and was closed automatically at the scheduled end.`, created_at: iso(p.end), read_at: iso(addMin(p.end, 90)) });
    }
    if (flags.early_end) {
      alerts.push({ type: "early_end", session_id: sessionId, course_id: courseIds[p.slot.code], subject_profile_id: instructorId, recipient_id: null,
        message: `${label} was closed after 40% of its scheduled time (minimum is 50%).`, created_at: iso(closedAt), read_at: null });
    }

    // ---- the student
    const outcome = OUTCOMES[idx % OUTCOMES.length];
    const recordId = randomUUID();
    const scanDev = (t: Date, extra: Record<string, unknown>) => ({
      event_id: randomUUID(), device_id: deviceId, kind: "scan", profile_id: studentId, session_id: sessionId,
      device_time: iso(t), received_at: iso(addSec(t, 0.4)), ...extra,
    });

    if (outcome === "absent") {
      records.push({ id: recordId, session_id: sessionId, student_id: studentId, final_status: "absent" });
      if (flaggedRemaining > 0) flaggedRemaining--;
      return;
    }

    const isLate = outcome === "late";
    const checkIn = isLate ? addMin(p.start, between(16, 28)) : addMin(p.start, between(-9, 12));
    const proxy = outcome.startsWith("proxy");
    const fingerprintOnly = outcome === "present_fp";

    // verification at check-in
    const reasons: string[] = [];
    if (highSecurity) reasons.push("high_security");
    if (flaggedRemaining > 0) reasons.push("flagged_card");
    if (outcome === "present_verified" || proxy) reasons.push("random");
    const verifyNeeded = !fingerprintOnly && reasons.length > 0;

    let ciVerification: string = "not_required";
    if (fingerprintOnly) ciVerification = "passed";
    else if (verifyNeeded) ciVerification = proxy ? (outcome === "proxy_pending" ? "timeout" : "failed") : "passed";

    if (fingerprintOnly) {
      events.push(scanDev(checkIn, { credential_type: "fingerprint", credential_value: String(S.slot), result: "CHECKED_IN", duration_ms: between(2300, 3400) }));
    } else if (verifyNeeded) {
      // duration_ms as the device reports it: the tap itself, then "Place finger" screen → result (section 7)
      const tapMs = between(700, 1100);
      const fingerMs = proxy && ciVerification === "timeout" ? 10_000 + between(0, 300) : between(2600, 5300);
      const total = fingerMs;
      events.push(scanDev(checkIn, { credential_type: "card", credential_value: S.card, result: "VERIFY_REQUIRED", verify_reasons: reasons, duration_ms: tapMs }));
      events.push({
        ...scanDev(addSec(checkIn, (tapMs + fingerMs) / 1000), {
          kind: "verify", credential_type: "fingerprint",
          credential_value: proxy ? (ciVerification === "timeout" ? null : "9") : String(S.slot),
          result: proxy ? "SUSPECTED_PROXY" : "VERIFIED", reason: proxy ? (ciVerification === "timeout" ? "timeout" : "no_match") : null,
          verify_reasons: reasons, duration_ms: total,
          // as the live API stores it: profile_id = whose finger matched (nobody here), details = whose card it was
          profile_id: proxy ? null : studentId,
          details: { expected_profile_id: studentId, card_uid: S.card, verification: proxy ? (ciVerification === "timeout" ? "timeout" : "failed") : "passed" },
        }),
      });
    } else {
      events.push(scanDev(checkIn, { credential_type: "card", credential_value: S.card, result: "CHECKED_IN", duration_ms: between(850, 1600) }));
    }

    // check-out
    let checkOut: Date | null = null;
    if (outcome !== "no_checkout" && outcome !== "no_checkout_override" && (!proxy || outcome === "proxy_cleared")) {
      const windowEnd = addMin(closedAt, 10);
      const span = Math.max(1, (windowEnd.getTime() - effectiveCheckoutFrom.getTime()) / 60_000);
      checkOut = addMin(effectiveCheckoutFrom, between(0, Math.floor(span)));
      if (idx === 3) {
        // a "too early" attempt before the real check-out
        events.push(scanDev(addMin(effectiveCheckoutFrom, -25), { credential_type: "card", credential_value: S.card, result: "REJECTED", reason: "too_early_checkout", duration_ms: between(800, 1200) }));
      }
      events.push(scanDev(checkOut, { credential_type: fingerprintOnly ? "fingerprint" : "card", credential_value: fingerprintOnly ? String(S.slot) : S.card, result: "CHECKED_OUT", duration_ms: between(850, 1500) }));
    }

    const rec: Record<string, unknown> = {
      id: recordId, session_id: sessionId, student_id: studentId,
      check_in_at: iso(checkIn), check_in_status: isLate ? "late" : "on_time",
      check_in_method: fingerprintOnly ? "fingerprint" : "card", check_in_verification: ciVerification,
      check_out_at: checkOut ? iso(checkOut) : null,
      check_out_method: checkOut ? (fingerprintOnly ? "fingerprint" : "card") : null,
      check_out_verification: checkOut ? (fingerprintOnly ? "passed" : "not_required") : null,
      suspected_proxy: proxy,
      final_status: proxy ? "suspected_proxy" : checkOut ? (isLate ? "late" : "present") : "no_checkout",
    };

    if (outcome === "no_checkout_override") {
      Object.assign(rec, {
        override_status: "present", override_reason: "Left at 11:40 with permission (clinic appointment).",
        overridden_by: instructorId, overridden_at: iso(addMin(closedAt, 30)),
      });
      audit.push({ actor_id: instructorId, action: "attendance.override", entity: "attendance_record", entity_id: recordId,
        before: { final_status: "no_checkout" }, after: { override_status: "present" }, at: iso(addMin(closedAt, 30)) });
    }

    if (proxy) {
      const when = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Kigali" }).format(checkIn);
      const why = ciVerification === "timeout" ? "nobody placed a finger within 10 s" : "the fingerprint did not match";
      for (const r of [instructorId, null]) alerts.push({
        type: "suspected_proxy", session_id: sessionId, course_id: courseIds[p.slot.code], subject_profile_id: studentId, recipient_id: r,
        message: `${S.name}'s card was tapped at ${when} in ${label}, but ${why}.`,
        created_at: iso(addSec(checkIn, 12)), read_at: outcome === "proxy_pending" ? null : iso(addMin(checkIn, 120)),
      });
      lastProxyRecord = recordId;
      flaggedRemaining = 3;
      if (outcome === "proxy_confirmed") {
        Object.assign(rec, { proxy_review: "confirmed", final_status: "absent", proxy_review_note: "Classmate admitted tapping the card. Counted absent.", proxy_reviewed_by: instructorId, proxy_reviewed_at: iso(addMin(closedAt, 60)) });
        audit.push({ actor_id: instructorId, action: "proxy.confirm", entity: "attendance_record", entity_id: recordId, after: { proxy_review: "confirmed" }, at: iso(addMin(closedAt, 60)) });
      } else if (outcome === "proxy_cleared") {
        Object.assign(rec, {
          proxy_review: "cleared", proxy_review_note: "Cut on the enrolled finger; identity confirmed in class.", proxy_reviewed_by: adminId,
          proxy_reviewed_at: iso(addMin(closedAt, 45)), final_status: isLate ? "late" : "present",
        });
        audit.push({ actor_id: adminId, action: "proxy.clear", entity: "attendance_record", entity_id: recordId, after: { proxy_review: "cleared" }, at: iso(addMin(closedAt, 45)) });
      } else {
        rec.proxy_review = "pending";
      }
    } else if (flaggedRemaining > 0) {
      flaggedRemaining--;
    }
    records.push(rec);
  });

  // a stranger's card nobody owns (logged as UNKNOWN_CREDENTIAL)
  if (sessionPlan.length > 4) {
    const p = sessionPlan[4];
    events.push({ event_id: randomUUID(), device_id: deviceId, kind: "scan", credential_type: "card", credential_value: "DEADBEEF", profile_id: null,
      session_id: null, device_time: iso(addMin(p.start, 3)), received_at: iso(addMin(p.start, 3)), result: "UNKNOWN_CREDENTIAL", duration_ms: 900 });
  }

  await check("sessions", db.from("class_sessions").insert(sessionsRows, { defaultToNull: false }));
  await check("attendance", db.from("attendance_records").insert(records, { defaultToNull: false }));
  if (lastProxyRecord && flaggedRemaining > 0) {
    await check("card flag", db.from("card_flags").insert({ card_uid: S.card, profile_id: studentId, reason: "suspected_proxy", remaining_sessions: flaggedRemaining, source_record_id: lastProxyRecord }, { defaultToNull: false }));
  }

  // ------------------------------------------------------------------ experiment
  console.log("Experiment run …");
  const expSession = sessionsRows[Math.min(7, sessionsRows.length - 1)];
  const expStart = new Date(String(expSession.opened_at));
  const runId = randomUUID();
  await check("experiment run", db.from("experiment_runs").insert({
    id: runId, name: "Pilot: shared-card test (Room B)", session_id: expSession.id, verify_rate_pct: 20, status: "completed",
    notes: "12 volunteers. Volunteers B tapped volunteer A's card on cue; genuine taps by card owners in between.",
    started_at: iso(addMin(expStart, 2)), ended_at: iso(addMin(expStart, 30)), created_by: adminId,
  }, { defaultToNull: false }));

  // 24 attempts: 10 shared cards (2 caught), 14 genuine (3 verified, 1 false alarm), plus 4 fingerprint-only
  const attempts: Record<string, unknown>[] = [];
  const plan: { shared: boolean; method: "card" | "card_fingerprint" | "fingerprint"; verification: string; detected: boolean | null }[] = [
    ...Array.from({ length: 8 }, () => ({ shared: true, method: "card" as const, verification: "not_required", detected: false })),
    { shared: true, method: "card_fingerprint", verification: "failed", detected: true },
    { shared: true, method: "card_fingerprint", verification: "timeout", detected: true },
    ...Array.from({ length: 10 }, () => ({ shared: false, method: "card" as const, verification: "not_required", detected: null })),
    { shared: false, method: "card_fingerprint", verification: "passed", detected: null },
    { shared: false, method: "card_fingerprint", verification: "passed", detected: null },
    { shared: false, method: "card_fingerprint", verification: "passed", detected: null },
    { shared: false, method: "card_fingerprint", verification: "timeout", detected: null }, // false alarm: dry finger
    ...Array.from({ length: 4 }, () => ({ shared: false, method: "fingerprint" as const, verification: "passed", detected: null })),
  ];
  plan.sort(() => rand() - 0.5);
  plan.forEach((a, i) => {
    const t = addSec(addMin(expStart, 3), i * between(35, 70));
    const uid = `E0${(0x51a20 + (i % 12) * 7).toString(16).toUpperCase().padStart(6, "0")}`;
    const duration = a.method === "card" ? between(800, 1500) : a.method === "fingerprint" ? between(2200, 3400) : a.verification === "timeout" ? between(10_600, 11_400) : between(3600, 6200);
    const eventRowId = randomUUID();
    events.push({
      id: eventRowId, event_id: randomUUID(), device_id: deviceId, kind: a.method === "card" ? "scan" : "verify",
      credential_type: a.method === "fingerprint" ? "fingerprint" : "card", credential_value: a.method === "fingerprint" ? String(20 + (i % 12)) : uid,
      profile_id: null, session_id: expSession.id, device_time: iso(t), received_at: iso(addSec(t, 0.4)),
      result: a.verification === "failed" || a.verification === "timeout" ? "SUSPECTED_PROXY" : a.method === "card" ? "CHECKED_IN" : "VERIFIED",
      reason: a.verification === "timeout" ? "timeout" : a.verification === "failed" ? "no_match" : null,
      verify_reasons: a.method === "card_fingerprint" ? ["random"] : null, duration_ms: duration, experiment_run_id: runId,
      details: { volunteer: `V${String((i % 12) + 1).padStart(2, "0")}` },
    });
    attempts.push({
      run_id: runId, card_uid: uid, is_shared: a.shared, scan_event_id: eventRowId,
      detected: a.shared ? a.detected : a.verification === "timeout" || a.verification === "failed",
      verification: a.verification, duration_ms: duration, method: a.method, attempted_at: iso(t),
      note: a.shared ? `V${String(((i + 6) % 12) + 1).padStart(2, "0")} used V${String((i % 12) + 1).padStart(2, "0")}'s card` : null,
    });
  });

  // insert scan events in chunks, then attempts (they reference scan_events)
  for (let i = 0; i < events.length; i += 200) await check("scan events", db.from("scan_events").insert(events.slice(i, i + 200), { defaultToNull: false }));
  await check("experiment attempts", db.from("experiment_attempts").insert(attempts, { defaultToNull: false }));
  await check("alerts", db.from("alerts").insert(alerts, { defaultToNull: false }));

  audit.unshift(
    { actor_id: adminId, action: "device.create", entity: "device", entity_id: deviceId, after: { name: "Room B Device" }, at: iso(subDays(now, 31)) },
    ...people.map((p) => ({ actor_id: adminId, action: "card.assign", entity: "card", entity_id: p.card, after: { profile_id: p.id }, at: assignedAt })),
    ...people.map((p) => ({ actor_id: adminId, action: "fingerprint.enroll", entity: "fingerprint", entity_id: `${deviceId}:${p.slot}`, after: { profile_id: p.id, slot: p.slot }, at: assignedAt })),
    { actor_id: adminId, action: "experiment.complete", entity: "experiment_run", entity_id: runId, after: { attempts: plan.length }, at: iso(addMin(expStart, 30)) },
  );
  await check("audit", db.from("audit_log").insert(audit, { defaultToNull: false }));

  // keep the device key for the simulator CLI (phase 4); .env.local is git-ignored
  const envPath = ".env.local";
  const env = readFileSync(envPath, "utf8").replace(/^SIM_DEVICE_KEY=.*\n?/m, "");
  writeFileSync(envPath, `${env.trimEnd()}\n\n# Device key for "Room B Device" (from npm run seed)\nSIM_DEVICE_KEY=${deviceKey.key}\n`);

  console.log(`
Done.
  sessions ${sessionsRows.length} · attendance ${records.length} · scan events ${events.length} · alerts ${alerts.length}

  Demo logins (password for all three: ${DEMO_PASSWORD})
    admin       ${PEOPLE.admin.email}
    instructor  ${PEOPLE.instructor.email}   or ${PEOPLE.instructor.staff}
    student     ${PEOPLE.student.email}      or ${PEOPLE.student.reg}

  Room B Device API key saved to web/.env.local as SIM_DEVICE_KEY (prefix ${deviceKey.prefix}…)
`);
}

main().catch((err: unknown) => {
  console.error("\nSeed failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
