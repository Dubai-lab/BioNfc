/**
 * Attendance rules engine — every rule from CLAUDE.md section 6, in one pure module.
 *
 *   processScan(world, input, deps)                → card tap / fingerprint on the device
 *   processVerification(world, token, fp, at, deps) → fingerprint after VERIFY_REQUIRED
 *   processInstructorAction(world, input, deps)     → "*" menu: set check-out, high security, close
 *   runScheduledChecks(world, now, alreadyAlerted)  → auto-close + instructor-late alerts
 *   replayOfflineBatch(world, events, deps)         → offline queue from the SD card, re-checked
 *   applyEffects(world, effects)                    → the in-memory state after an outcome
 *
 * Nothing here touches the database, the network or the clock: the caller passes `at`,
 * a random source and an id generator, and persists the returned effects.
 */
import { formatInTimeZone } from "date-fns-tz";
import { kigaliToUtc } from "@/lib/time";
import { courseLine, duration, hhmm, lcd, lcdName, shortName, TZ } from "./lcd";
import type {
  AlertEffect, Attendance, CardFlag, CheckInStatus, ClosedBy, Deps, Effect, FinalStatus, FingerprintResult,
  Outcome, PendingVerification, Person, ScanInput, ScanMethod, Session, Settings, Slot, VerificationStatus,
  VerifyReason, World,
} from "./types";

const MIN = 60_000;
const SEC = 1_000;

/** An instructor's second scan within this many minutes of opening does NOT close the class (accidental double scan). */
export const CLOSE_GUARD_MIN = 2;
/** Extra seconds a pending verification lives beyond verify_timeout_s, to cover the network round trip. */
export const PENDING_GRACE_S = 5;

// ---------------------------------------------------------------------------
// settings & windows
// ---------------------------------------------------------------------------

export function settingsFor(world: World, courseId: string): Settings {
  const o = world.courseSettings[courseId] ?? {};
  const merged = { ...world.settings };
  for (const [k, v] of Object.entries(o)) {
    if (v !== null && v !== undefined) (merged as Record<string, number>)[k] = v as number;
  }
  return merged;
}

/** All the instants that matter for one session (section 6.3). */
export function sessionWindows(session: Pick<Session, "scheduledStart" | "scheduledEnd" | "checkoutFrom" | "closedAt">, s: Settings) {
  const start = session.scheduledStart.getTime();
  const end = session.scheduledEnd.getTime();
  const close = session.closedAt?.getTime() ?? end;
  const checkoutFrom = Math.min(session.checkoutFrom?.getTime() ?? end, session.closedAt?.getTime() ?? Infinity);
  return {
    checkInOpens: start - s.checkin_opens_before_min * MIN,
    onTimeUntil: start + s.on_time_until_min * MIN,
    lateUntil: start + s.late_until_min * MIN,
    checkoutFrom,
    checkoutUntil: close + s.checkout_grace_min * MIN,
  };
}

// ---------------------------------------------------------------------------
// outcome helpers
// ---------------------------------------------------------------------------

type Partial4 = [string?, string?, string?, string?];

function out(o: Omit<Outcome, "lcd" | "effects" | "sessionId" | "personId"> & {
  lines: Partial4;
  effects?: Effect[];
  sessionId?: string | null;
  personId?: string | null;
}): Outcome {
  const { lines, effects = [], sessionId = null, personId = null, ...rest } = o;
  return { ...rest, lcd: lcd(...lines), effects, sessionId, personId };
}

const reject = (reason: Outcome["reason"], lines: Partial4, ids: { sessionId?: string | null; personId?: string | null } = {}): Outcome =>
  out({ result: "REJECTED", reason, led: "red", beep: 2, lines, ...ids });

const course = (s: { courseName: string; courseCode: string }) => courseLine(s.courseName, s.courseCode);

const isOpen = (s: Session) => s.closedAt === null;

function findAttendance(world: World, sessionId: string, studentId: string) {
  return world.attendance.find((a) => a.sessionId === sessionId && a.studentId === studentId) ?? null;
}

const emptyAttendance = (sessionId: string, studentId: string): Attendance => ({
  sessionId, studentId,
  checkInAt: null, checkInStatus: null, checkInMethod: null, checkInVerification: null,
  checkOutAt: null, checkOutMethod: null, checkOutVerification: null,
  suspectedProxy: false, proxyReview: null, finalStatus: null,
});

const isEnrolled = (world: World, courseId: string, studentId: string) =>
  world.enrollments.some((e) => e.courseId === courseId && e.studentId === studentId);

// ---------------------------------------------------------------------------
// final status (section 6.5)
// ---------------------------------------------------------------------------

/**
 * Present = on-time check-in + check-out · Late = late check-in + check-out ·
 * No check-out = checked in only · Suspected proxy = a failed verification not yet cleared
 * (confirmed → absent) · Absent = no valid check-in. Overrides are applied on top by the caller.
 */
export function computeFinalStatus(a: Attendance): FinalStatus {
  if (a.suspectedProxy && a.proxyReview !== "cleared") return a.proxyReview === "confirmed" ? "absent" : "suspected_proxy";
  if (!a.checkInAt) return "absent";
  if (!a.checkOutAt) return "no_checkout";
  return a.checkInStatus === "late" ? "late" : "present";
}

/** Status shown live while the session is open is null; it is fixed once the session closes. */
function withFinal(a: Attendance, session: Session | undefined): Attendance {
  return { ...a, finalStatus: session && session.closedAt ? computeFinalStatus(a) : null };
}

// ---------------------------------------------------------------------------
// instructor: open / close (section 6.2)
// ---------------------------------------------------------------------------

function openSession(world: World, slot: Slot, instructor: Person, at: Date, deps: Deps): Outcome {
  const s = settingsFor(world, slot.courseId);
  const lateByMin = Math.round((at.getTime() - slot.start.getTime()) / MIN);
  const late = at.getTime() > slot.start.getTime() + s.instructor_late_alert_min * MIN;
  const session: Session = {
    id: deps.newId(),
    slotId: slot.id,
    courseId: slot.courseId,
    courseCode: slot.courseCode,
    courseName: slot.courseName,
    instructorId: slot.instructorId,
    scheduledStart: slot.start,
    scheduledEnd: slot.end,
    openedAt: at,
    openedBy: instructor.id,
    checkoutFrom: null,
    highSecurity: false,
    closedAt: null,
    closedBy: null,
    flags: late ? { instructor_late: true, late_by_min: lateByMin } : {},
  };
  const effects: Effect[] = [{ type: "session_open", session }];
  if (late) {
    effects.push(alert({
      type: "instructor_late", sessionId: session.id, courseId: slot.courseId, subjectId: instructor.id,
      recipients: "admin", instructorId: slot.instructorId,
      message: `${instructor.fullName} opened ${slot.courseName} ${slot.courseCode} ${lateByMin} min after the scheduled start.`,
      dedupeKey: `instructor_late:${slot.id}:${dayKey(slot.start)}`,
    }));
  }
  return out({
    result: "SESSION_OPENED", led: "green", beep: 1, sessionId: session.id, personId: instructor.id, effects,
    lines: [course(slot), "CLASS OPEN", `Opened ${hhmm(at)}`, late ? `Late by ${lateByMin} min` : "Students may tap"],
  });
}

export function closeSession(world: World, session: Session, at: Date, by: ClosedBy, actorId: string | null): Outcome {
  const s = settingsFor(world, session.courseId);
  const scheduledMs = session.scheduledEnd.getTime() - session.scheduledStart.getTime();
  const taughtMs = Math.max(0, at.getTime() - session.openedAt.getTime());
  const pct = Math.round((taughtMs / scheduledMs) * 100);
  const early = pct < s.min_teaching_pct;
  const flags = { ...session.flags, teaching_pct: pct, ...(early ? { early_end: true } : {}), ...(by === "system" ? { auto_closed: true } : {}) };
  const closed: Session = { ...session, closedAt: at, closedBy: by, flags };

  const effects: Effect[] = [{ type: "session_update", sessionId: session.id, patch: { closedAt: at, closedBy: by, flags } }];
  effects.push(...finalizeAttendance(world, closed));

  const label = `${session.courseName} ${session.courseCode}`;
  if (early) {
    effects.push(alert({
      type: "early_end", sessionId: session.id, courseId: session.courseId, subjectId: session.instructorId, recipients: "admin",
      instructorId: session.instructorId, message: `${label} was closed after ${pct}% of its scheduled time (minimum is ${s.min_teaching_pct}%).`,
      dedupeKey: `early_end:${session.id}`,
    }));
  }
  if (by === "system") {
    effects.push(alert({
      type: "auto_closed", sessionId: session.id, courseId: session.courseId, subjectId: session.instructorId, recipients: "both",
      instructorId: session.instructorId, message: `${label} was not closed on the reader and was closed automatically at ${hhmm(at)}.`,
      dedupeKey: `auto_closed:${session.id}`,
    }));
  }

  return out({
    result: "SESSION_CLOSED", led: "green", beep: 1, sessionId: session.id, personId: actorId, effects,
    lines: [course(session), "CLASS CLOSED", `Closed ${hhmm(at)}`, `Taught ${duration(taughtMs)}`],
  });
}

/** On close: every enrolled student gets a record with a final status (absent if they never came). */
function finalizeAttendance(world: World, closed: Session): Effect[] {
  const students = world.enrollments.filter((e) => e.courseId === closed.courseId).map((e) => e.studentId);
  const ids = new Set([...students, ...world.attendance.filter((a) => a.sessionId === closed.id).map((a) => a.studentId)]);
  return [...ids].map((studentId) => ({
    type: "attendance_upsert" as const,
    record: withFinal(findAttendance(world, closed.id, studentId) ?? emptyAttendance(closed.id, studentId), closed),
  }));
}

function instructorScan(world: World, person: Person, input: ScanInput, deps: Deps): Outcome {
  const at = input.at;
  if (input.credential.type === "card") {
    return reject("instructor_needs_fingerprint", ["Instructors:", "use your fingerprint", "to open or close", "a class"], { personId: person.id });
  }

  const open = world.sessions.find((s) => isOpen(s) && s.instructorId === person.id);
  if (open) {
    if (at.getTime() - open.openedAt.getTime() < CLOSE_GUARD_MIN * MIN) {
      return out({
        result: "ALREADY_DONE", reason: "class_already_open", led: "green", beep: 1, sessionId: open.id, personId: person.id,
        lines: [course(open), "Class already open", "Scan again later", "to close it"],
      });
    }
    return closeSession(world, open, at, "instructor", person.id);
  }

  const mine = world.slots.filter((slot) => {
    if (slot.instructorId !== person.id) return false;
    const s = settingsFor(world, slot.courseId);
    return at.getTime() >= slot.start.getTime() - s.checkin_opens_before_min * MIN && at.getTime() < slot.end.getTime();
  });
  const available = mine.filter((slot) => !world.sessions.some((x) => x.slotId === slot.id));
  const name = lcdName(person.fullName);

  if (available.length === 0) {
    if (mine.length > 0) return reject("session_already_closed", [course(mine[0]), "Class already", "closed today", name], { personId: person.id });
    return reject("no_class_scheduled", ["No class scheduled", "now for you", name], { personId: person.id });
  }

  if (available.length > 1) {
    const code = input.keypadInput?.replace(/\D/g, "");
    if (!code) {
      return out({
        result: "NEED_COURSE_CODE", led: "none", beep: 1, personId: person.id,
        lines: [`${available.length} classes now`, "Enter course code", "then press #", available.map((s) => s.courseCode).join(" ")],
      });
    }
    const match = available.find((s) => s.courseCode === code);
    if (!match) return reject("wrong_course_code", ["Wrong course code", `You typed ${code}`, "Try again", available.map((s) => s.courseCode).join(" ")], { personId: person.id });
    return openSession(world, match, person, at, deps);
  }

  return openSession(world, available[0], person, at, deps);
}

// ---------------------------------------------------------------------------
// students (sections 6.3, 6.4)
// ---------------------------------------------------------------------------

/** Pick the session a student's tap is about, or explain why there is none. */
function pickStudentSession(world: World, student: Person, at: Date): { session: Session } | { rejection: Outcome } {
  const live = world.sessions.filter((s) => {
    if (isOpen(s)) return true;
    const w = sessionWindows(s, settingsFor(world, s.courseId));
    return at.getTime() <= w.checkoutUntil; // closed, but still inside check-out grace
  });
  const mine = live.filter((s) => isEnrolled(world, s.courseId, student.id));
  const name = lcdName(student.fullName);

  if (mine.length === 0) {
    const openOther = live.find(isOpen);
    if (openOther) {
      return { rejection: reject("not_in_course", [course(openOther), name, "Not in this course", ""], { sessionId: openOther.id, personId: student.id }) };
    }
    // Nothing live: explain using today's timetable (up to an hour after a class ends).
    const slot = world.slots.find((sl) => {
      if (!isEnrolled(world, sl.courseId, student.id)) return false;
      const s = settingsFor(world, sl.courseId);
      return at.getTime() >= sl.start.getTime() - s.checkin_opens_before_min * MIN && at.getTime() < sl.end.getTime() + 60 * MIN;
    });
    if (slot) {
      const done = world.sessions.find((x) => x.slotId === slot.id);
      const ids = { sessionId: done?.id ?? null, personId: student.id };
      if (done) {
        const rec = findAttendance(world, done.id, student.id);
        if (rec?.checkOutAt) {
          return { rejection: out({ result: "ALREADY_DONE", reason: "already_checked_out", led: "green", beep: 1, ...ids, lines: [course(slot), name, "Already checked out", `at ${hhmm(rec.checkOutAt)}`] }) };
        }
        if (rec?.checkInAt) return { rejection: reject("checkout_closed", [course(slot), name, "Check-out closed", ""], ids) };
        return { rejection: reject("session_closed", [course(slot), "Class is closed", name, ""], ids) };
      }
      if (at.getTime() < slot.end.getTime()) {
        return { rejection: reject("class_not_open", [course(slot), "Class not open yet", "Wait for the", "instructor"], ids) };
      }
    }
    return { rejection: reject("no_class_now", ["No class now", name, "Check your", "timetable"], { personId: student.id }) };
  }

  // Prefer a session where this student still has something to do.
  const sorted = [...mine].sort((a, b) => {
    const pa = findAttendance(world, a.id, student.id)?.checkOutAt ? 1 : 0;
    const pb = findAttendance(world, b.id, student.id)?.checkOutAt ? 1 : 0;
    return pa - pb || a.scheduledStart.getTime() - b.scheduledStart.getTime();
  });
  return { session: sorted[0] };
}

function studentScan(world: World, student: Person, input: ScanInput, deps: Deps): Outcome {
  const at = input.at;
  const picked = pickStudentSession(world, student, at);
  if ("rejection" in picked) return picked.rejection;
  const session = picked.session;
  const s = settingsFor(world, session.courseId);
  const w = sessionWindows(session, s);
  const rec = findAttendance(world, session.id, student.id);
  const name = lcdName(student.fullName);
  const ids = { sessionId: session.id, personId: student.id };
  const t = at.getTime();

  const waiting = world.pending.find((p) => !p.resolved && p.sessionId === session.id && p.studentId === student.id && p.expiresAt.getTime() >= t);
  if (waiting) {
    return out({ result: "ALREADY_DONE", reason: "verification_pending", led: "none", beep: 1, ...ids, lines: [course(session), name, "Waiting for", "fingerprint"] });
  }

  let kind: "check_in" | "check_out";
  let status: CheckInStatus | null = null;

  if (!rec?.checkInAt) {
    if (session.closedAt) return reject("session_closed", [course(session), "Class is closed", name, ""], ids);
    if (t < w.checkInOpens) return reject("too_early", [course(session), name, "Too early", `Check-in from ${hhmm(new Date(w.checkInOpens))}`], ids);
    if (t > w.lateUntil) return reject("checkin_closed", [course(session), name, "Check-in closed", `Closed at ${hhmm(new Date(w.lateUntil))}`], ids);
    kind = "check_in";
    status = t <= w.onTimeUntil ? "on_time" : "late";
  } else if (!rec.checkOutAt) {
    if (t >= w.checkoutFrom && t <= w.checkoutUntil) {
      kind = "check_out";
    } else if (t < w.checkoutFrom) {
      if (t <= w.lateUntil) {
        return out({ result: "ALREADY_DONE", reason: "already_checked_in", led: "green", beep: 1, ...ids, lines: [course(session), name, "Already checked in", `at ${hhmm(rec.checkInAt)}`] });
      }
      return reject("too_early_checkout", [course(session), name, "Too early to check", `out. From ${hhmm(new Date(w.checkoutFrom))}`], ids);
    } else {
      return reject("checkout_closed", [course(session), name, "Check-out closed", ""], ids);
    }
  } else {
    return out({ result: "ALREADY_DONE", reason: "already_checked_out", led: "green", beep: 1, ...ids, lines: [course(session), name, "Already checked out", `at ${hhmm(rec.checkOutAt)}`] });
  }

  // Fingerprint on its own (forgot the card) counts as verified.
  if (input.credential.type === "fingerprint") {
    return record(world, session, student, kind, at, status, "fingerprint", "passed", false);
  }

  const cardUid = input.credential.value.toUpperCase();
  const reasons = verifyReasons(world, session, cardUid, input, s, deps);
  if (reasons.length === 0) {
    const o = record(world, session, student, kind, at, status, "card", "not_required", false);
    o.effects.push({ type: "recent_tap", cardUid, at });
    return o;
  }

  const token = deps.newId();
  const pending: PendingVerification = {
    id: deps.newId(), token, sessionId: session.id, studentId: student.id, studentName: student.fullName, cardUid,
    kind, scanAt: at, checkInStatus: status, reasons,
    expiresAt: new Date(t + (s.verify_timeout_s + PENDING_GRACE_S) * SEC), resolved: false,
  };
  return out({
    result: "VERIFY_REQUIRED", led: "none", beep: 1, ...ids,
    verify: { token, reasons, timeoutS: s.verify_timeout_s, expiresAt: pending.expiresAt },
    effects: [{ type: "pending_create", pending }, { type: "recent_tap", cardUid, at }],
    lines: ["Verify identity", "Place finger:", shortName(student.fullName), `${s.verify_timeout_s}s`],
  });
}

/**
 * Section 6.4 step 1. The random draw ALWAYS happens (even when another reason already applies)
 * so that the measured random rate stays honest for the experiment statistics.
 */
export function verifyReasons(world: World, session: Session, cardUid: string, input: ScanInput, s: Settings, deps: Deps): VerifyReason[] {
  const reasons: VerifyReason[] = [];
  const rate = input.verifyRateOverride ?? s.verify_rate_pct;
  if (deps.randomInt(100) < rate) reasons.push("random");

  const t = input.at.getTime();
  const rapid = world.recentCardTaps.some(
    (tap) => tap.cardUid !== cardUid && t >= tap.at.getTime() && t - tap.at.getTime() <= s.rapid_tap_window_s * SEC,
  );
  if (rapid) reasons.push("rapid_tap");
  if (world.cardFlags.some((f) => f.cardUid === cardUid && f.remainingSessions > 0)) reasons.push("flagged_card");
  if (session.highSecurity) reasons.push("high_security");
  if (input.forceVerify) reasons.push("forced");
  for (const r of input.extraReasons ?? []) if (!reasons.includes(r)) reasons.push(r);
  return reasons;
}

/** Writes a check-in or check-out and builds the LCD answer. */
function record(
  world: World, session: Session, student: Person, kind: "check_in" | "check_out", at: Date,
  status: CheckInStatus | null, method: ScanMethod, verification: VerificationStatus, suspected: boolean,
  resultOverride?: "VERIFIED" | "SUSPECTED_PROXY",
): Outcome {
  const prev = findAttendance(world, session.id, student.id) ?? emptyAttendance(session.id, student.id);
  const next: Attendance =
    kind === "check_in"
      ? { ...prev, checkInAt: at, checkInStatus: status, checkInMethod: method, checkInVerification: verification }
      : { ...prev, checkOutAt: at, checkOutMethod: method, checkOutVerification: verification };
  if (suspected) {
    next.suspectedProxy = true;
    next.proxyReview = "pending";
  }

  const effects: Effect[] = [{ type: "attendance_upsert", record: withFinal(next, session) }];
  // A flagged card "uses up" one of its N verified sessions at each new check-in.
  if (kind === "check_in" && student.cardUid && world.cardFlags.some((f) => f.cardUid === student.cardUid && f.remainingSessions > 0)) {
    effects.push({ type: "card_flag_consume", cardUid: student.cardUid });
  }

  const name = lcdName(student.fullName);
  const ids = { sessionId: session.id, personId: student.id, recorded: kind, verification };

  if (suspected) {
    return out({ result: "SUSPECTED_PROXY", led: "red", beep: 2, ...ids, effects, lines: ["Not verified", "Reported to", "instructor", ""] });
  }
  const verified = verification === "passed" && method === "card";
  const result = resultOverride ?? (kind === "check_in" ? "CHECKED_IN" : "CHECKED_OUT");
  const line4 =
    kind === "check_in"
      ? `${status === "late" ? "Late" : "On time"}${verified ? ", verified" : ""}`
      : verified ? "Verified. Goodbye" : "Goodbye";
  return out({
    result, led: "green", beep: 1, ...ids, effects,
    lines: [course(session), name, `${kind === "check_in" ? "Checked in" : "Checked out"} ${hhmm(at)}`, line4],
  });
}

// ---------------------------------------------------------------------------
// public: scan
// ---------------------------------------------------------------------------

export function processScan(world: World, input: ScanInput, deps: Deps): Outcome {
  const p = input.person;
  if (!p) {
    return input.credential.type === "card"
      ? out({ result: "UNKNOWN_CREDENTIAL", led: "red", beep: 2, lines: ["Unknown card", input.credential.value.toUpperCase(), "Ask the admin to", "register it"] })
      : out({ result: "UNKNOWN_CREDENTIAL", led: "red", beep: 2, lines: ["Finger not found", "Try again or", "tap your card", ""] });
  }
  if (!p.active) return reject("account_disabled", ["Account disabled", lcdName(p.fullName), "See the admin", ""], { personId: p.id });
  if (p.role === "admin") return reject("admin_use_menu", ["Admin", lcdName(p.fullName), "Press * for the", "admin menu"], { personId: p.id });
  if (p.role === "instructor") return instructorScan(world, p, input, deps);
  return studentScan(world, p, input, deps);
}

// ---------------------------------------------------------------------------
// public: verification result (section 6.4 step 4)
// ---------------------------------------------------------------------------

export function processVerification(world: World, token: string, fp: FingerprintResult, at: Date, students: (id: string) => Person | null): Outcome {
  const pending = world.pending.find((p) => p.token === token);
  if (!pending) return reject("verification_not_found", ["Verification", "not found", "Tap your card", "again"]);
  if (pending.resolved) {
    return out({ result: "ALREADY_DONE", reason: "verification_resolved", led: "none", beep: 0, sessionId: pending.sessionId, personId: pending.studentId, lines: ["Already recorded", "", "", ""] });
  }
  const session = world.sessions.find((s) => s.id === pending.sessionId);
  const student = students(pending.studentId);
  if (!session || !student) return reject("verification_not_found", ["Verification", "not found", "Tap your card", "again"]);

  const expired = at.getTime() > pending.expiresAt.getTime();
  const passed = !expired && fp.matchedProfileId === pending.studentId;
  const verification: VerificationStatus = passed
    ? "passed"
    : expired || (fp.matchedProfileId === null && fp.reason !== "no_match")
      ? "timeout"
      : "failed";

  const o = record(world, session, student, pending.kind, pending.scanAt, pending.checkInStatus, "card", verification, !passed, passed ? "VERIFIED" : "SUSPECTED_PROXY");
  o.effects.unshift({ type: "pending_resolve", pendingId: pending.id, outcome: verification });

  if (!passed) {
    const s = settingsFor(world, session.courseId);
    o.effects.push({ type: "card_flag_set", flag: { cardUid: pending.cardUid, studentId: pending.studentId, remainingSessions: s.flagged_verify_sessions } });
    const why =
      verification === "timeout"
        ? `nobody placed a finger within ${s.verify_timeout_s} s`
        : fp.matchedProfileId
          ? "the fingerprint belongs to someone else"
          : "the fingerprint did not match";
    o.effects.push(alert({
      type: "suspected_proxy", sessionId: session.id, courseId: session.courseId, subjectId: pending.studentId, recipients: "both",
      instructorId: session.instructorId,
      message: `${pending.studentName}'s card was tapped at ${hhmm(pending.scanAt)} in ${session.courseName} ${session.courseCode}, but ${why}.`,
      dedupeKey: `suspected_proxy:${pending.id}`,
    }));
  }
  return o;
}

// ---------------------------------------------------------------------------
// public: instructor "*" menu (section 6.2 steps 2–4)
// ---------------------------------------------------------------------------

export interface InstructorActionInput {
  at: Date;
  person: Person | null;
  action: "set_checkout" | "high_security" | "close";
  value?: string;
}

/** "1200", "12:00" or "9:30" → { h, m } */
export function parseClock(v: string | undefined): { h: number; m: number } | null {
  const digits = (v ?? "").replace(/\D/g, "");
  if (digits.length < 3 || digits.length > 4) return null;
  const h = Number(digits.slice(0, -2));
  const m = Number(digits.slice(-2));
  return h <= 23 && m <= 59 ? { h, m } : null;
}

export function processInstructorAction(world: World, input: InstructorActionInput): Outcome {
  const p = input.person;
  if (!p) return out({ result: "UNKNOWN_CREDENTIAL", led: "red", beep: 2, lines: ["Finger not found", "Try again", "", ""] });
  if (!p.active) return reject("account_disabled", ["Account disabled", lcdName(p.fullName), "See the admin", ""], { personId: p.id });
  if (p.role === "student") return reject("not_instructor", ["Instructors only", lcdName(p.fullName), "", ""], { personId: p.id });

  const open = world.sessions.filter(isOpen);
  const session = p.role === "admin" ? (open.length === 1 ? open[0] : undefined) : open.find((s) => s.instructorId === p.id);
  if (!session) return reject("no_open_session", ["No open class", "for you on this", "reader", ""], { personId: p.id });
  const ids = { sessionId: session.id, personId: p.id };

  if (input.action === "close") return closeSession(world, session, input.at, p.role === "admin" ? "admin" : "instructor", p.id);

  if (input.action === "high_security") {
    const on = !session.highSecurity;
    return out({
      result: "ACTION_DONE", led: "green", beep: 1, ...ids,
      effects: [{ type: "session_update", sessionId: session.id, patch: { highSecurity: on } }],
      lines: [course(session), `High security ${on ? "ON" : "OFF"}`, on ? "Every tap needs" : "Normal random", on ? "a fingerprint" : "checks"],
    });
  }

  const clock = parseClock(input.value);
  if (!clock) return reject("invalid_time", [course(session), "Invalid time", "Type e.g. 1200#", ""], ids);
  const date = formatInTimeZone(session.scheduledStart, TZ, "yyyy-MM-dd");
  const t = kigaliToUtc(date, `${String(clock.h).padStart(2, "0")}:${String(clock.m).padStart(2, "0")}`);
  if (t.getTime() <= session.openedAt.getTime() || t.getTime() > session.scheduledEnd.getTime()) {
    return reject("invalid_time", [course(session), "Time must be", `after ${hhmm(session.openedAt)}`, `and by ${hhmm(session.scheduledEnd)}`], ids);
  }
  return out({
    result: "ACTION_DONE", led: "green", beep: 1, ...ids,
    effects: [{ type: "session_update", sessionId: session.id, patch: { checkoutFrom: t } }],
    lines: [course(session), "Check-out time set", hhmm(t), ""],
  });
}

// ---------------------------------------------------------------------------
// public: scheduled jobs (section 6.6)
// ---------------------------------------------------------------------------

/**
 * "Forgot to close" (6.6): once the check-out grace period after the scheduled end has
 * passed, the session is closed AS OF the scheduled end (closed_by = system, flagged).
 * Waiting for the grace period lets an instructor who closes a few minutes late still
 * count as having closed it, and students can check out the whole time.
 */
export function autoCloseDue(world: World, now: Date): Outcome[] {
  return world.sessions
    .filter((s) => isOpen(s) && now.getTime() >= s.scheduledEnd.getTime() + settingsFor(world, s.courseId).checkout_grace_min * MIN)
    .map((s) => closeSession(world, s, s.scheduledEnd, "system", null));
}

/** Auto-close + "instructor has not opened the class" alerts. `alreadyAlerted` holds dedupe keys. */
export function runScheduledChecks(world: World, now: Date, alreadyAlerted: Set<string> = new Set()): Effect[] {
  const effects: Effect[] = [];
  let w = world;
  for (const o of autoCloseDue(world, now)) {
    effects.push(...o.effects);
    w = applyEffects(w, o.effects);
  }
  for (const slot of w.slots) {
    const s = settingsFor(w, slot.courseId);
    const due = slot.start.getTime() + s.instructor_late_alert_min * MIN;
    const key = `instructor_late:${slot.id}:${dayKey(slot.start)}`;
    if (now.getTime() >= due && now.getTime() < slot.end.getTime() && !w.sessions.some((x) => x.slotId === slot.id) && !alreadyAlerted.has(key)) {
      effects.push(alert({
        type: "instructor_late", sessionId: null, courseId: slot.courseId, subjectId: slot.instructorId, recipients: "admin",
        instructorId: slot.instructorId,
        message: `${slot.courseName} ${slot.courseCode} has not been opened ${s.instructor_late_alert_min} min after its ${hhmm(slot.start)} start.`,
        dedupeKey: key,
      }));
    }
  }
  return effects.filter((e) => e.type !== "alert" || !alreadyAlerted.has(e.alert.dedupeKey));
}

// ---------------------------------------------------------------------------
// public: offline batch re-check (sections 6.4 step 6, 7.6)
// ---------------------------------------------------------------------------

export interface OfflineEvent {
  eventId: string;
  kind: "scan" | "instructor_action";
  deviceTime: Date;
  credential?: { type: "card" | "fingerprint"; value: string };
  person: Person | null; // resolved by the server from the credential
  keypadInput?: string;
  action?: InstructorActionInput["action"];
  value?: string;
  /** What the device itself decided while offline. */
  deviceResult?: string;
  deviceVerify?: {
    performed: boolean;
    reasons: VerifyReason[];
    matchedProfileId: string | null; // resolved by the server from the matched slot
    reason?: FingerprintResult["reason"];
    durationMs?: number;
  };
}

export interface ReplayedEvent {
  eventId: string;
  outcome: Outcome;
  /** Where the server's verdict differs from what the device showed. */
  discrepancies: string[];
  /** Auto-closes that became due before this event (to be persisted first). */
  preEffects: Effect[];
}

/**
 * Re-runs an offline queue in device-time order with the same rules.
 * - Time windows are re-checked with the device's clock.
 * - The random draw is the device's own (it cannot be re-rolled after the fact).
 * - Any fingerprint the device took is re-checked against the server's roster.
 * - If the server would have required a fingerprint but the device did not ask
 *   (stale flagged-card list, etc.), the scan is accepted and the gap is reported.
 */
export function replayOfflineBatch(
  world: World, events: OfflineEvent[], deps: Pick<Deps, "newId">, people: (id: string) => Person | null,
): { world: World; results: ReplayedEvent[] } {
  const sorted = [...events].sort((a, b) => a.deviceTime.getTime() - b.deviceTime.getTime() || a.eventId.localeCompare(b.eventId));
  const results: ReplayedEvent[] = [];
  let w = world;

  for (const e of sorted) {
    const preEffects: Effect[] = [];
    for (const o of autoCloseDue(w, e.deviceTime)) {
      preEffects.push(...o.effects);
      w = applyEffects(w, o.effects);
    }
    const discrepancies: string[] = [];
    let outcome: Outcome;

    if (e.kind === "instructor_action") {
      outcome = processInstructorAction(w, { at: e.deviceTime, person: e.person, action: e.action ?? "close", value: e.value });
      w = applyEffects(w, outcome.effects);
    } else {
      const deviceRandom = e.deviceVerify?.reasons.includes("random") ?? false;
      const first = processScan(
        w,
        {
          at: e.deviceTime,
          credential: e.credential ?? { type: "card", value: "" },
          person: e.person,
          keypadInput: e.keypadInput,
          extraReasons: e.deviceVerify?.performed && !deviceRandom ? ["offline_device"] : undefined,
        },
        { newId: deps.newId, randomInt: () => (deviceRandom ? 0 : 99) },
      );
      w = applyEffects(w, first.effects);
      outcome = first;

      if (first.result === "VERIFY_REQUIRED" && first.verify) {
        if (e.deviceVerify?.performed) {
          const at = new Date(e.deviceTime.getTime() + Math.min(e.deviceVerify.durationMs ?? 0, 9_000));
          outcome = processVerification(w, first.verify.token, { matchedProfileId: e.deviceVerify.matchedProfileId, reason: e.deviceVerify.reason }, at, people);
        } else {
          outcome = acceptWithoutVerification(w, first.verify.token, people);
          discrepancies.push("verification_skipped_offline");
        }
        w = applyEffects(w, outcome.effects);
      }
    }

    if (e.deviceResult && e.deviceResult !== outcome.result) discrepancies.push(`device_said_${e.deviceResult}`);
    results.push({ eventId: e.eventId, outcome, discrepancies, preEffects });
  }
  return { world: w, results };
}

/** Offline only: the device didn't ask for a finger the server would have wanted. Accept, but say so. */
function acceptWithoutVerification(world: World, token: string, people: (id: string) => Person | null): Outcome {
  const pending = world.pending.find((p) => p.token === token)!;
  const session = world.sessions.find((s) => s.id === pending.sessionId)!;
  const student = people(pending.studentId)!;
  const o = record(world, session, student, pending.kind, pending.scanAt, pending.checkInStatus, "card", "not_required", false);
  o.effects.unshift({ type: "pending_resolve", pendingId: pending.id, outcome: "not_required" });
  return o;
}

// ---------------------------------------------------------------------------
// state reducer
// ---------------------------------------------------------------------------

export function applyEffects(world: World, effects: Effect[]): World {
  let w: World = world;
  for (const e of effects) {
    switch (e.type) {
      case "session_open":
        w = { ...w, sessions: [...w.sessions, e.session] };
        break;
      case "session_update": {
        const sessions = w.sessions.map((s) => (s.id === e.sessionId ? { ...s, ...e.patch } : s));
        w = { ...w, sessions };
        break;
      }
      case "attendance_upsert": {
        const rest = w.attendance.filter((a) => !(a.sessionId === e.record.sessionId && a.studentId === e.record.studentId));
        w = { ...w, attendance: [...rest, e.record] };
        break;
      }
      case "pending_create":
        w = { ...w, pending: [...w.pending, e.pending] };
        break;
      case "pending_resolve":
        w = { ...w, pending: w.pending.map((p) => (p.id === e.pendingId ? { ...p, resolved: true } : p)) };
        break;
      case "card_flag_set": {
        const rest = w.cardFlags.filter((f) => f.cardUid !== e.flag.cardUid);
        w = { ...w, cardFlags: [...rest, e.flag] };
        break;
      }
      case "card_flag_consume":
        w = { ...w, cardFlags: w.cardFlags.map((f) => (f.cardUid === e.cardUid ? { ...f, remainingSessions: Math.max(0, f.remainingSessions - 1) } : f)) };
        break;
      case "recent_tap":
        w = { ...w, recentCardTaps: [...w.recentCardTaps.filter((t) => e.at.getTime() - t.at.getTime() < 60_000), { cardUid: e.cardUid, at: e.at }] };
        break;
      case "alert":
        break; // persisted by the caller only
    }
  }
  return w;
}

// ---------------------------------------------------------------------------

function alert(a: AlertEffect): Effect {
  return { type: "alert", alert: a };
}

const dayKey = (d: Date) => formatInTimeZone(d, TZ, "yyyy-MM-dd");

export type { CardFlag };
