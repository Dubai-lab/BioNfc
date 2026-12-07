import { describe, expect, it } from "vitest";
import {
  applyEffects, computeFinalStatus, parseClock, processInstructorAction, replayOfflineBatch, runScheduledChecks, type OfflineEvent,
} from "../engine";
import type { Attendance, Effect, World } from "../types";
import {
  ALINE, att, byId, card, DAY, deps, DIANE, ERIC, expectLcdOk, finger, GRACE, JEAN, k, KEVIN, openEnglish, PAUL, scan, verify, world,
} from "./fixtures";

const alerts = (effects: Effect[]) => effects.filter((e) => e.type === "alert").map((e) => (e.type === "alert" ? e.alert : null)!);

// ===========================================================================
describe("student check-in windows (6.3)", () => {
  it("checks in on time and prints the exact LCD from the spec", () => {
    const { o, w } = scan(openEnglish(), card(JEAN, k("08:03")));
    expect(o.result).toBe("CHECKED_IN");
    expect(o.lcd).toEqual(["ENGLISH 101", "Jean MUGISHA", "Checked in 08:03", "On time"]);
    expect(o.led).toBe("green");
    expect(o.beep).toBe(1);
    expect(att(w, "jean")).toMatchObject({ checkInStatus: "on_time", checkInMethod: "card", checkInVerification: "not_required", finalStatus: null });
  });

  it("accepts check-in from 07:50 (10 min before start)", () => {
    const w = openEnglish(world(), k("07:50"));
    expect(scan(w, card(JEAN, k("07:50"))).o.result).toBe("CHECKED_IN");
  });

  it("on time up to 08:15 inclusive, late after", () => {
    expect(att(scan(openEnglish(), card(JEAN, k("08:15"))).w, "jean")?.checkInStatus).toBe("on_time");
    const late = scan(openEnglish(), card(JEAN, k("08:15:01")));
    expect(late.o.lcd[3]).toBe("Late");
    expect(att(late.w, "jean")?.checkInStatus).toBe("late");
  });

  it("late until 08:30, then refuses with 'Check-in closed'", () => {
    expect(att(scan(openEnglish(), card(JEAN, k("08:30"))).w, "jean")?.checkInStatus).toBe("late");
    const { o } = scan(openEnglish(), card(JEAN, k("08:31")));
    expect(o).toMatchObject({ result: "REJECTED", reason: "checkin_closed", led: "red", beep: 2 });
    expect(o.lcd[2]).toBe("Check-in closed");
  });

  it("refuses when the class has not been opened yet", () => {
    const { o } = scan(world(), card(JEAN, k("07:55")));
    expect(o).toMatchObject({ result: "REJECTED", reason: "class_not_open" });
    expect(o.lcd[1]).toBe("Class not open yet");
  });

  it("refuses when there is no class at all", () => {
    expect(scan(world(), card(JEAN, k("15:00"))).o.reason).toBe("no_class_now");
  });

  it("refuses a student who is not enrolled ('Not in this course') and still logs who it was", () => {
    const { o, w } = scan(openEnglish(), card(PAUL, k("08:05")));
    expect(o).toMatchObject({ result: "REJECTED", reason: "not_in_course", personId: "paul" });
    expect(o.lcd[2]).toBe("Not in this course");
    expect(w.attendance).toHaveLength(0);
  });

  it("ignores a duplicate check-in ('Already checked in')", () => {
    let w = scan(openEnglish(), card(JEAN, k("08:03"))).w;
    const r = scan(w, card(JEAN, k("08:10")));
    w = r.w;
    expect(r.o).toMatchObject({ result: "ALREADY_DONE", reason: "already_checked_in" });
    expect(r.o.lcd[2]).toBe("Already checked in");
    expect(att(w, "jean")?.checkInAt).toEqual(k("08:03"));
  });

  it("accepts a fingerprint on its own as a verified check-in and draws no random number", () => {
    const d = deps();
    const { o, w } = scan(openEnglish(), finger(JEAN, k("08:04")), d);
    expect(o.result).toBe("CHECKED_IN");
    expect(att(w, "jean")).toMatchObject({ checkInMethod: "fingerprint", checkInVerification: "passed" });
    expect(d.calls).toBe(0);
  });

  it("unknown card and unknown finger", () => {
    const c = scan(openEnglish(), { at: k("08:01"), credential: { type: "card", value: "deadbeef" }, person: null }).o;
    expect(c).toMatchObject({ result: "UNKNOWN_CREDENTIAL", led: "red" });
    expect(c.lcd.slice(0, 2)).toEqual(["Unknown card", "DEADBEEF"]);
    expect(scan(openEnglish(), { at: k("08:01"), credential: { type: "fingerprint", value: "99" }, person: null }).o.lcd[0]).toBe("Finger not found");
  });

  it("refuses a disabled account and sends the admin to the menu", () => {
    expect(scan(openEnglish(), card({ ...JEAN, active: false }, k("08:01"))).o.reason).toBe("account_disabled");
    expect(scan(openEnglish(), card(GRACE, k("08:01"))).o.reason).toBe("admin_use_menu");
  });
});

// ===========================================================================
describe("student check-out (6.3)", () => {
  const checkedIn = () => scan(openEnglish(), card(JEAN, k("08:03"))).w;

  it("refuses an early check-out with the time it opens", () => {
    const { o } = scan(checkedIn(), card(JEAN, k("10:00")));
    expect(o).toMatchObject({ result: "REJECTED", reason: "too_early_checkout" });
    expect(o.lcd.slice(2)).toEqual(["Too early to check", "out. From 13:00"]);
  });

  it("checks out from the scheduled end (default check-out time)", () => {
    const { o, w } = scan(checkedIn(), card(JEAN, k("13:00")));
    expect(o.result).toBe("CHECKED_OUT");
    expect(o.lcd[2]).toBe("Checked out 13:00");
    expect(att(w, "jean")?.checkOutMethod).toBe("card");
  });

  it("uses the check-out time the instructor set (* + finger + 1200#)", () => {
    let w = checkedIn();
    const a = processInstructorAction(w, { at: k("09:00"), person: ERIC, action: "set_checkout", value: "1200" });
    expectLcdOk(a);
    expect(a.lcd.slice(1, 3)).toEqual(["Check-out time set", "12:00"]);
    w = applyEffects(w, a.effects);
    expect(scan(w, card(JEAN, k("11:59"))).o.reason).toBe("too_early_checkout");
    expect(scan(w, card(JEAN, k("12:05"))).o.result).toBe("CHECKED_OUT");
  });

  it("allows check-out until 15 min after the class closes, then refuses", () => {
    let w = checkedIn();
    w = scan(w, finger(ERIC, k("12:50"))).w; // closed early-ish by the instructor
    // closed at 12:50 → check-out from 12:50 until 12:50 + 15 min = 13:05
    expect(scan(w, card(JEAN, k("12:50"))).o.result).toBe("CHECKED_OUT");
    expect(scan(w, card(JEAN, k("13:05"))).o.result).toBe("CHECKED_OUT");
    expect(scan(w, card(JEAN, k("13:05:01"))).o.reason).toBe("checkout_closed");
  });

  it("closing the class early opens check-out immediately", () => {
    let w = checkedIn();
    w = scan(w, finger(ERIC, k("11:00"))).w;
    expect(scan(w, card(JEAN, k("11:01"))).o.result).toBe("CHECKED_OUT");
  });

  it("says 'Already checked out' on a second tap", () => {
    const w = scan(checkedIn(), card(JEAN, k("13:01"))).w;
    expect(scan(w, card(JEAN, k("13:02"))).o).toMatchObject({ result: "ALREADY_DONE", reason: "already_checked_out" });
  });

  it("a student who never checked in cannot check in after the class is closed", () => {
    const w = scan(openEnglish(), finger(ERIC, k("12:55"))).w;
    expect(scan(w, card(ALINE, k("13:00"))).o.reason).toBe("session_closed");
  });
});

// ===========================================================================
describe("instructor controls (6.2)", () => {
  it("a card alone is never accepted for instructor actions", () => {
    const { o, w } = scan(world(), card(ERIC, k("07:58")));
    expect(o).toMatchObject({ result: "REJECTED", reason: "instructor_needs_fingerprint" });
    expect(w.sessions).toHaveLength(0);
  });

  it("opens with a fingerprint: 'ENGLISH 101' / 'CLASS OPEN'", () => {
    const { o, w } = scan(world(), finger(ERIC, k("07:58")));
    expect(o.result).toBe("SESSION_OPENED");
    expect(o.lcd.slice(0, 2)).toEqual(["ENGLISH 101", "CLASS OPEN"]);
    expect(w.sessions[0]).toMatchObject({ courseId: "c101", openedBy: "eric", closedAt: null, flags: {} });
    expect(alerts(o.effects)).toHaveLength(0);
  });

  it("cannot open before the check-in window or for someone else's class", () => {
    expect(scan(world(), finger(ERIC, k("07:49"))).o.reason).toBe("no_class_scheduled");
    expect(scan(world(), finger(DIANE, k("08:00"))).o.reason).toBe("no_class_scheduled");
    expect(scan(world(), finger(ERIC, k("13:00"))).o.reason).toBe("no_class_scheduled");
  });

  it("flags a late instructor and alerts the admin", () => {
    const { o, w } = scan(world(), finger(ERIC, k("08:22")));
    expect(w.sessions[0].flags).toEqual({ instructor_late: true, late_by_min: 22 });
    expect(alerts(o.effects)[0]).toMatchObject({ type: "instructor_late", recipients: "admin" });
    expect(o.lcd[3]).toBe("Late by 22 min");
  });

  it("ignores an accidental second scan right after opening", () => {
    const w = openEnglish();
    expect(scan(w, finger(ERIC, k("07:59"))).o).toMatchObject({ result: "ALREADY_DONE", reason: "class_already_open" });
  });

  it("closes with a second fingerprint, records teaching time, and finalizes every enrolled student", () => {
    let w = openEnglish();
    w = scan(w, card(JEAN, k("08:03"))).w;
    w = scan(w, card(ALINE, k("08:20"))).w;
    w = scan(w, card(JEAN, k("13:00"))).w;
    const { o, w: closed } = scan(w, finger(ERIC, k("13:00")));
    expect(o.result).toBe("SESSION_CLOSED");
    expect(o.lcd).toEqual(["ENGLISH 101", "CLASS CLOSED", "Closed 13:00", "Taught 5h 02m"]);
    expect(closed.sessions[0]).toMatchObject({ closedBy: "instructor", flags: { teaching_pct: 101 } });
    expect(att(closed, "jean")?.finalStatus).toBe("present");
    expect(att(closed, "aline")?.finalStatus).toBe("no_checkout");
    expect(att(closed, "kevin")?.finalStatus).toBe("absent");
    expect(att(closed, "paul")).toBeUndefined();
    // checking out during the grace period updates the final status
    const after = scan(closed, card(ALINE, k("13:10"))).w;
    expect(att(after, "aline")?.finalStatus).toBe("late");
  });

  it("cannot reopen a class that was already closed today", () => {
    const w = scan(openEnglish(), finger(ERIC, k("12:30"))).w;
    expect(scan(w, finger(ERIC, k("12:40"))).o.reason).toBe("session_already_closed");
  });

  it("asks for the course code when two of the instructor's classes match", () => {
    const w = world({
      slots: [
        { id: "s101", courseId: "c101", courseCode: "101", courseName: "English", instructorId: "eric", start: k("08:00"), end: k("13:00") },
        { id: "s201", courseId: "c201", courseCode: "201", courseName: "Networking", instructorId: "eric", start: k("08:00"), end: k("10:00") },
      ],
    });
    const ask = scan(w, finger(ERIC, k("07:58")));
    expect(ask.o.result).toBe("NEED_COURSE_CODE");
    expect(ask.o.lcd[1]).toBe("Enter course code");
    expect(ask.w.sessions).toHaveLength(0);

    expect(scan(w, finger(ERIC, k("07:58"), { keypadInput: "999" })).o.reason).toBe("wrong_course_code");

    const ok = scan(w, finger(ERIC, k("07:58"), { keypadInput: "201#" }));
    expect(ok.o.result).toBe("SESSION_OPENED");
    expect(ok.w.sessions[0].courseCode).toBe("201");
  });

  it("high-security toggle and the * menu permissions", () => {
    const w = openEnglish();
    const on = processInstructorAction(w, { at: k("08:01"), person: ERIC, action: "high_security" });
    expectLcdOk(on);
    expect(on.lcd[1]).toBe("High security ON");
    expect(applyEffects(w, on.effects).sessions[0].highSecurity).toBe(true);

    expect(processInstructorAction(w, { at: k("08:01"), person: JEAN, action: "close" }).reason).toBe("not_instructor");
    expect(processInstructorAction(w, { at: k("08:01"), person: DIANE, action: "close" }).reason).toBe("no_open_session");
    expect(processInstructorAction(w, { at: k("08:01"), person: GRACE, action: "close" }).result).toBe("SESSION_CLOSED");
  });

  it("validates the typed check-out time", () => {
    const w = openEnglish();
    const bad = (value: string) => processInstructorAction(w, { at: k("09:00"), person: ERIC, action: "set_checkout", value }).reason;
    expect(bad("2500")).toBe("invalid_time");
    expect(bad("12")).toBe("invalid_time");
    expect(bad("1400")).toBe("invalid_time"); // after scheduled end
    expect(bad("0730")).toBe("invalid_time"); // before the class opened
    expect(parseClock("12:00")).toEqual({ h: 12, m: 0 });
    expect(parseClock("930")).toEqual({ h: 9, m: 30 });
  });
});

// ===========================================================================
describe("safeguards and scheduled jobs (6.6)", () => {
  it("auto-closes (as of the scheduled end) once the grace period is over", () => {
    let w = scan(openEnglish(), card(JEAN, k("08:03"))).w;
    expect(runScheduledChecks(w, k("13:14"))).toEqual([]); // the instructor can still close it themselves
    const effects = runScheduledChecks(w, k("13:15"));
    w = applyEffects(w, effects);
    expect(w.sessions[0]).toMatchObject({ closedBy: "system", closedAt: k("13:00"), flags: { auto_closed: true } });
    expect(alerts(effects).map((a) => a.type)).toContain("auto_closed");
    expect(alerts(effects).find((a) => a.type === "auto_closed")?.recipients).toBe("both");
    expect(att(w, "jean")?.finalStatus).toBe("no_checkout");
  });

  it("an instructor who closes a few minutes after the end still counts as closing it", () => {
    const w = scan(openEnglish(), finger(ERIC, k("13:05"))).w;
    expect(w.sessions[0]).toMatchObject({ closedBy: "instructor", closedAt: k("13:05") });
  });

  it("does nothing before the scheduled end", () => {
    expect(runScheduledChecks(openEnglish(), k("12:59"))).toEqual([]);
  });

  it("flags a class closed before 50% of its time", () => {
    const { o, w } = scan(openEnglish(world(), k("08:00")), finger(ERIC, k("10:00")));
    expect(w.sessions[0].flags).toMatchObject({ early_end: true, teaching_pct: 40 });
    expect(alerts(o.effects)[0]).toMatchObject({ type: "early_end", recipients: "admin" });
  });

  it("does not flag a class closed at exactly 50%", () => {
    const { w } = scan(openEnglish(world(), k("08:00")), finger(ERIC, k("10:30")));
    expect(w.sessions[0].flags.early_end).toBeUndefined();
  });

  it("alerts the admin once when a class is not opened 15 min after start", () => {
    expect(runScheduledChecks(world(), k("08:14"))).toEqual([]);
    const first = runScheduledChecks(world(), k("08:16"));
    expect(alerts(first)).toHaveLength(1);
    expect(alerts(first)[0]).toMatchObject({ type: "instructor_late", sessionId: null });
    const keys = new Set(alerts(first).map((a) => a.dedupeKey));
    expect(runScheduledChecks(world(), k("08:30"), keys)).toEqual([]);
  });

  it("uses per-course overrides", () => {
    const w = openEnglish(world({ courseSettings: { c101: { late_until_min: 45 } } }));
    expect(scan(w, card(JEAN, k("08:40"))).o.result).toBe("CHECKED_IN");
  });
});

// ===========================================================================
describe("final status (6.5)", () => {
  const base: Attendance = {
    sessionId: "s", studentId: "x", checkInAt: k("08:00"), checkInStatus: "on_time", checkInMethod: "card", checkInVerification: "not_required",
    checkOutAt: k("13:00"), checkOutMethod: "card", checkOutVerification: "not_required", suspectedProxy: false, proxyReview: null, finalStatus: null,
  };
  it.each([
    ["present", {}],
    ["late", { checkInStatus: "late" }],
    ["no_checkout", { checkOutAt: null }],
    ["absent", { checkInAt: null, checkOutAt: null }],
    ["suspected_proxy", { suspectedProxy: true, proxyReview: "pending" }],
    ["absent", { suspectedProxy: true, proxyReview: "confirmed" }],
    ["present", { suspectedProxy: true, proxyReview: "cleared" }],
  ] as const)("%s", (expected, patch) => {
    expect(computeFinalStatus({ ...base, ...(patch as Partial<Attendance>) })).toBe(expected);
  });
});

// ===========================================================================
describe("Kigali time zone", () => {
  it("08:00 in Kigali is 06:00 UTC", () => {
    expect(k("08:00").toISOString()).toBe(`${DAY}T06:00:00.000Z`);
  });

  it("applies windows and prints times in Kigali time, not UTC", () => {
    const w = openEnglish(world(), new Date(`${DAY}T05:50:00Z`)); // 07:50 Kigali
    const { o } = scan(w, card(JEAN, new Date(`${DAY}T06:03:00Z`)));
    expect(o.lcd[2]).toBe("Checked in 08:03");
    expect(o.lcd[3]).toBe("On time");
    expect(scan(world(), finger(ERIC, new Date(`${DAY}T05:49:00Z`))).o.reason).toBe("no_class_scheduled"); // 07:49 Kigali
  });
});

// ===========================================================================
describe("random fingerprint verification (6.4)", () => {
  it("random hit: roll below the rate → VERIFY_REQUIRED with the student's short name", () => {
    const { o, w } = scan(openEnglish(), card(JEAN, k("08:03")), deps(19));
    expect(o.result).toBe("VERIFY_REQUIRED");
    expect(o.verify).toMatchObject({ reasons: ["random"], timeoutS: 10 });
    expect(o.lcd).toEqual(["Verify identity", "Place finger:", "Jean M.", "10s"]);
    expect(o.verify!.expiresAt).toEqual(new Date(k("08:03").getTime() + 15_000));
    expect(att(w, "jean")).toBeUndefined(); // not final yet
    expect(w.pending).toHaveLength(1);
  });

  it("random miss: roll equal to the rate → recorded straight away", () => {
    expect(scan(openEnglish(), card(JEAN, k("08:03")), deps(20)).o.result).toBe("CHECKED_IN");
  });

  it("rate 0 never asks, rate 100 always asks", () => {
    const w0 = openEnglish(world({ settings: { ...world().settings, verify_rate_pct: 0 } }));
    expect(scan(w0, card(JEAN, k("08:03")), deps(0)).o.result).toBe("CHECKED_IN");
    const w100 = openEnglish(world({ settings: { ...world().settings, verify_rate_pct: 100 } }));
    expect(scan(w100, card(JEAN, k("08:03")), deps(99)).o.result).toBe("VERIFY_REQUIRED");
  });

  it("experiment rate override and simulator 'force verification'", () => {
    expect(scan(openEnglish(), card(JEAN, k("08:03"), { verifyRateOverride: 50 }), deps(40)).o.verify?.reasons).toEqual(["random"]);
    expect(scan(openEnglish(), card(JEAN, k("08:03"), { forceVerify: true })).o.verify?.reasons).toEqual(["forced"]);
  });

  it("verifies on check-out too", () => {
    const w = scan(openEnglish(), card(JEAN, k("08:03"))).w;
    const { o } = scan(w, card(JEAN, k("13:01")), deps(5));
    expect(o.result).toBe("VERIFY_REQUIRED");
  });

  it("rapid tap: a different card within 3 s on the same device", () => {
    let w = openEnglish();
    w = scan(w, card(ALINE, k("08:03:00"))).w;
    const r = scan(w, card(JEAN, k("08:03:02")));
    expect(r.o.verify?.reasons).toEqual(["rapid_tap"]);

    const slow = scan(w, card(JEAN, k("08:03:04")));
    expect(slow.o.result).toBe("CHECKED_IN");
  });

  it("rapid tap does not trigger on the same card twice", () => {
    let w = openEnglish();
    w = scan(w, card(JEAN, k("08:03:00"))).w;
    w = scan(w, card(JEAN, k("13:00:00"))).w;
    expect(w.recentCardTaps.every((t) => t.cardUid === "A1B2C3D4")).toBe(true);
    expect(scan(w, card(JEAN, k("13:00:01"))).o.reason).toBe("already_checked_out");
  });

  it("flagged card is always verified", () => {
    const w = openEnglish(world({ cardFlags: [{ cardUid: "A1B2C3D4", studentId: "jean", remainingSessions: 2 }] }));
    expect(scan(w, card(JEAN, k("08:03"))).o.verify?.reasons).toEqual(["flagged_card"]);
  });

  it("high-security session verifies every tap, and still draws the random number", () => {
    let w = openEnglish();
    w = applyEffects(w, processInstructorAction(w, { at: k("08:00"), person: ERIC, action: "high_security" }).effects);
    const d = deps(50);
    const { o } = scan(w, card(JEAN, k("08:03")), d);
    expect(o.verify?.reasons).toEqual(["high_security"]);
    expect(d.calls).toBe(1);
  });

  it("collects every reason that applies", () => {
    let w = openEnglish(world({ cardFlags: [{ cardUid: "A1B2C3D4", studentId: "jean", remainingSessions: 1 }] }));
    w = scan(w, card(ALINE, k("08:03:00"))).w;
    expect(scan(w, card(JEAN, k("08:03:01")), deps(3)).o.verify?.reasons).toEqual(["random", "rapid_tap", "flagged_card"]);
  });

  it("pass: the right finger records the check-in at the TAP time with 'verified'", () => {
    let w = openEnglish();
    const tap = scan(w, card(JEAN, k("08:14:55")), deps(0));
    w = tap.w;
    const { o, w: after } = verify(w, tap.o.verify!.token, "jean", k("08:15:03"));
    expect(o).toMatchObject({ result: "VERIFIED", led: "green", recorded: "check_in", verification: "passed" });
    expect(o.lcd).toEqual(["ENGLISH 101", "Jean MUGISHA", "Checked in 08:14", "On time, verified"]);
    expect(att(after, "jean")).toMatchObject({ checkInAt: k("08:14:55"), checkInStatus: "on_time", checkInVerification: "passed", suspectedProxy: false });
    expect(after.pending[0].resolved).toBe(true);
    expect(alerts(o.effects)).toHaveLength(0);
  });

  it("wrong finger: SUSPECTED_PROXY, red + 2 beeps, alerts instructor and admin, flags the card", () => {
    let w = openEnglish();
    const tap = scan(w, card(JEAN, k("08:05")), deps(0));
    w = tap.w;
    const { o, w: after } = verify(w, tap.o.verify!.token, "aline", k("08:05:06"));
    expect(o).toMatchObject({ result: "SUSPECTED_PROXY", led: "red", beep: 2, verification: "failed" });
    expect(o.lcd).toEqual(["Not verified", "Reported to", "instructor", ""]);
    expect(att(after, "jean")).toMatchObject({ checkInVerification: "failed", suspectedProxy: true, proxyReview: "pending" });
    expect(after.cardFlags).toEqual([{ cardUid: "A1B2C3D4", studentId: "jean", remainingSessions: 3 }]);
    const a = alerts(o.effects);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ type: "suspected_proxy", recipients: "both", instructorId: "eric", subjectId: "jean" });
    expect(a[0].message).toContain("belongs to someone else");
  });

  it("no match on the sensor → failed; no finger → timeout", () => {
    const tap = scan(openEnglish(), card(JEAN, k("08:05")), deps(0));
    expect(verify(tap.w, tap.o.verify!.token, null, k("08:05:04"), "no_match").o.verification).toBe("failed");
    const t = verify(tap.w, tap.o.verify!.token, null, k("08:05:10"), "timeout");
    expect(t.o).toMatchObject({ result: "SUSPECTED_PROXY", verification: "timeout" });
    expect(att(t.w, "jean")?.checkInVerification).toBe("timeout");
  });

  it("an answer that arrives after the pending verification expired counts as timeout, even with the right finger", () => {
    const tap = scan(openEnglish(), card(JEAN, k("08:05")), deps(0));
    expect(verify(tap.w, tap.o.verify!.token, "jean", k("08:05:16")).o.verification).toBe("timeout");
  });

  it("a second tap while a verification is waiting does not start another one", () => {
    const tap = scan(openEnglish(), card(JEAN, k("08:05")), deps(0));
    expect(scan(tap.w, card(JEAN, k("08:05:03"))).o.reason).toBe("verification_pending");
  });

  it("unknown or already-used tokens", () => {
    const tap = scan(openEnglish(), card(JEAN, k("08:05")), deps(0));
    expect(verify(tap.w, "nope", "jean", k("08:05:03")).o.reason).toBe("verification_not_found");
    const done = verify(tap.w, tap.o.verify!.token, "jean", k("08:05:03")).w;
    expect(verify(done, tap.o.verify!.token, "jean", k("08:05:04")).o.reason).toBe("verification_resolved");
  });

  it("a failed verification at check-out marks the record suspected", () => {
    let w = scan(openEnglish(), card(JEAN, k("08:03"))).w;
    const tap = scan(w, card(JEAN, k("13:01")), deps(0));
    w = verify(tap.w, tap.o.verify!.token, null, k("13:01:11"), "timeout").w;
    expect(att(w, "jean")).toMatchObject({ checkOutVerification: "timeout", suspectedProxy: true });
  });

  it("the flag expires after N sessions (N = 3)", () => {
    // Session 1 (Mon 16): somebody else uses Jean's card → flagged for 3 sessions
    const days = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"];
    let flags: World["cardFlags"] = [];
    const reasonsPerDay: string[][] = [];

    days.forEach((date, i) => {
      let w = openEnglish(world({ cardFlags: flags }, date), k("07:58", date));
      const tap = scan(w, card(JEAN, k("08:03", date)), deps(i === 0 ? 0 : 99)); // random only on day 1
      w = tap.w;
      reasonsPerDay.push(tap.o.verify?.reasons ?? []);
      if (tap.o.verify) w = verify(w, tap.o.verify.token, i === 0 ? "aline" : "jean", k("08:03:05", date)).w;
      flags = w.cardFlags;
    });

    expect(reasonsPerDay).toEqual([["random"], ["flagged_card"], ["flagged_card"], ["flagged_card"], []]);
    expect(flags[0].remainingSessions).toBe(0);
  });
});

// ===========================================================================
describe("offline batch re-check (6.4 step 6, 7.6)", () => {
  let n = 0;
  const ev = (e: Partial<OfflineEvent> & Pick<OfflineEvent, "deviceTime" | "person">): OfflineEvent => ({
    eventId: `e${String(++n).padStart(3, "0")}`,
    kind: "scan",
    credential: e.person?.role === "instructor" ? { type: "fingerprint", value: "2" } : { type: "card", value: e.person?.cardUid ?? "FFFFFFFF" },
    ...e,
  });
  const ids = () => { let i = 0; return { newId: () => `r-${++i}` }; };

  it("replays in device-time order with the same rules, whatever order the events arrive in", () => {
    const events = [
      ev({ deviceTime: k("13:01"), person: JEAN, deviceResult: "CHECKED_OUT" }),
      ev({ deviceTime: k("08:03"), person: JEAN, deviceResult: "CHECKED_IN" }),
      ev({ deviceTime: k("07:58"), person: ERIC, deviceResult: "SESSION_OPENED" }),
      ev({ deviceTime: k("13:05"), person: ERIC, deviceResult: "SESSION_CLOSED" }),
    ];
    const { world: w, results } = replayOfflineBatch(world(), events, ids(), byId);
    expect(results.map((r) => r.outcome.result)).toEqual(["SESSION_OPENED", "CHECKED_IN", "CHECKED_OUT", "SESSION_CLOSED"]);
    expect(results.every((r) => r.discrepancies.length === 0)).toBe(true);
    expect(att(w, "jean")?.finalStatus).toBe("present");
    expect(att(w, "kevin")?.finalStatus).toBe("absent");
  });

  it("re-checks time windows and reports where the device was wrong", () => {
    const { results } = replayOfflineBatch(
      world(),
      [ev({ deviceTime: k("07:58"), person: ERIC }), ev({ deviceTime: k("08:45"), person: JEAN, deviceResult: "CHECKED_IN" }), ev({ deviceTime: k("08:46"), person: PAUL, deviceResult: "CHECKED_IN" })],
      ids(), byId,
    );
    expect(results[1].outcome.reason).toBe("checkin_closed");
    expect(results[1].discrepancies).toEqual(["device_said_CHECKED_IN"]);
    expect(results[2].outcome.reason).toBe("not_in_course");
  });

  it("re-checks the device's fingerprint against the server roster", () => {
    const { results, world: w } = replayOfflineBatch(
      world(),
      [
        ev({ deviceTime: k("07:58"), person: ERIC }),
        ev({ deviceTime: k("08:03"), person: JEAN, deviceResult: "VERIFIED", deviceVerify: { performed: true, reasons: ["random"], matchedProfileId: "aline", durationMs: 4200 } }),
      ],
      ids(), byId,
    );
    expect(results[1].outcome.result).toBe("SUSPECTED_PROXY");
    expect(results[1].discrepancies).toEqual(["device_said_VERIFIED"]);
    expect(att(w, "jean")?.suspectedProxy).toBe(true);
  });

  it("honours a passed offline verification", () => {
    const { results, world: w } = replayOfflineBatch(
      world(),
      [ev({ deviceTime: k("07:58"), person: ERIC }), ev({ deviceTime: k("08:03"), person: JEAN, deviceResult: "VERIFIED", deviceVerify: { performed: true, reasons: ["random"], matchedProfileId: "jean", durationMs: 3900 } })],
      ids(), byId,
    );
    expect(results[1].outcome.result).toBe("VERIFIED");
    expect(att(w, "jean")?.checkInVerification).toBe("passed");
  });

  it("accepts but reports a tap the server would have verified (stale flagged-card list on the device)", () => {
    const flagged = world({ cardFlags: [{ cardUid: "A1B2C3D4", studentId: "jean", remainingSessions: 2 }] });
    const { results, world: w } = replayOfflineBatch(
      flagged,
      [ev({ deviceTime: k("07:58"), person: ERIC }), ev({ deviceTime: k("08:03"), person: JEAN, deviceResult: "CHECKED_IN" })],
      ids(), byId,
    );
    expect(results[1].outcome.result).toBe("CHECKED_IN");
    expect(results[1].discrepancies).toEqual(["verification_skipped_offline"]);
    expect(att(w, "jean")?.checkInVerification).toBe("not_required");
  });

  it("a verification the device ran for its own reasons still counts on the server", () => {
    const { results } = replayOfflineBatch(
      world(),
      [ev({ deviceTime: k("07:58"), person: ERIC }), ev({ deviceTime: k("08:03"), person: JEAN, deviceVerify: { performed: true, reasons: ["flagged_card"], matchedProfileId: null, reason: "timeout", durationMs: 10_400 } })],
      ids(), byId,
    );
    expect(results[1].outcome).toMatchObject({ result: "SUSPECTED_PROXY", verification: "timeout" });
  });

  it("auto-closes between offline events when the instructor forgot", () => {
    const { world: w, results } = replayOfflineBatch(
      world(),
      [ev({ deviceTime: k("07:58"), person: ERIC }), ev({ deviceTime: k("08:03"), person: JEAN }), ev({ deviceTime: k("13:20"), person: JEAN })],
      ids(), byId,
    );
    expect(w.sessions[0]).toMatchObject({ closedBy: "system" });
    expect(results[2].outcome.reason).toBe("checkout_closed"); // 13:00 + 15 min grace has passed
    expect(att(w, "jean")?.finalStatus).toBe("no_checkout");
  });

  it("replays instructor * actions", () => {
    const { world: w } = replayOfflineBatch(
      world(),
      [ev({ deviceTime: k("07:58"), person: ERIC }), ev({ deviceTime: k("08:30"), person: ERIC, kind: "instructor_action", action: "set_checkout", value: "1200" })],
      ids(), byId,
    );
    expect(w.sessions[0].checkoutFrom).toEqual(k("12:00"));
  });
});

// ===========================================================================
describe("LCD text", () => {
  it("long course and student names are cut to 20 characters", () => {
    const w = openEnglish(
      world({ slots: [{ ...world().slots[0], courseName: "Advanced Telecommunication Systems" }] }),
    );
    const longName = { ...KEVIN, fullName: "Jean-Baptiste Habyarimana Nshimiyimana" };
    const { o } = scan(w, card(longName, k("08:02")));
    expect(o.lcd[0]).toBe("ADVANCED TELECOM 101");
    expect(o.lcd[1]).toHaveLength(20);
  });
});
