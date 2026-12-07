/** Test fixtures: one classroom (Room B) on Monday 16 Nov 2026, Kigali time. */
import { expect } from "vitest";
import { kigaliToUtc } from "@/lib/time";
import { applyEffects, processScan, processVerification } from "../engine";
import { DEFAULT_SETTINGS, type Deps, type Outcome, type Person, type ScanInput, type Slot, type World } from "../types";

export const DAY = "2026-11-16"; // a Monday

/** Kigali wall-clock "08:03" or "08:03:02" on DAY (or another date) → UTC instant */
export function k(time: string, date = DAY): Date {
  const [hm, sec] = [time.slice(0, 5), Number(time.slice(6, 8) || 0)];
  return new Date(kigaliToUtc(date, hm).getTime() + sec * 1000);
}

export const ERIC: Person = { id: "eric", role: "instructor", fullName: "Eric Habimana", active: true, cardUid: "4F2A9C11" };
export const DIANE: Person = { id: "diane", role: "instructor", fullName: "Diane Mukamana", active: true, cardUid: "4F2A9C22" };
export const JEAN: Person = { id: "jean", role: "student", fullName: "Jean Mugisha", active: true, cardUid: "A1B2C3D4" };
export const ALINE: Person = { id: "aline", role: "student", fullName: "Aline Uwase", active: true, cardUid: "B2C3D4E5" };
export const KEVIN: Person = { id: "kevin", role: "student", fullName: "Kevin Niyonzima", active: true, cardUid: "C3D4E5F6" }; // enrolled, never comes
export const PAUL: Person = { id: "paul", role: "student", fullName: "Paul Ndayisaba", active: true, cardUid: "D4E5F607" }; // not enrolled
export const GRACE: Person = { id: "grace", role: "admin", fullName: "Grace Uwimana", active: true, cardUid: "7C3E0B52" };

export const PEOPLE = [ERIC, DIANE, JEAN, ALINE, KEVIN, PAUL, GRACE];
export const byId = (id: string) => PEOPLE.find((p) => p.id === id) ?? null;

export function englishSlot(date = DAY): Slot {
  return { id: `slot-101-${date}`, courseId: "c101", courseCode: "101", courseName: "English", instructorId: "eric", start: k("08:00", date), end: k("13:00", date) };
}

/** Room B on DAY: English 101 08:00–13:00 (Eric). Jean, Aline, Kevin enrolled. */
export function world(over: Partial<World> = {}, date = DAY): World {
  return {
    deviceId: "dev-b",
    settings: { ...DEFAULT_SETTINGS },
    courseSettings: {},
    slots: [englishSlot(date)],
    sessions: [],
    attendance: [],
    enrollments: [
      { courseId: "c101", studentId: "jean" },
      { courseId: "c101", studentId: "aline" },
      { courseId: "c101", studentId: "kevin" },
    ],
    recentCardTaps: [],
    cardFlags: [],
    pending: [],
    ...over,
  };
}

/**
 * Deterministic deps. `rolls` are returned by randomInt in order; after that every
 * roll is 99 (= never below a verify rate < 100). `calls` counts draws.
 */
export function deps(...rolls: number[]): Deps & { calls: number } {
  let n = 0;
  const d = {
    calls: 0,
    randomInt: (max: number) => {
      d.calls++;
      const v = rolls.length ? rolls.shift()! : 99;
      expect(v).toBeLessThan(max);
      return v;
    },
    newId: () => `id-${++n}`,
  };
  return d;
}

/** Every LCD answer must be exactly 4 lines of at most 20 characters. */
export function expectLcdOk(o: Outcome) {
  expect(o.lcd).toHaveLength(4);
  for (const line of o.lcd) {
    expect(line.length, `LCD line too long: "${line}"`).toBeLessThanOrEqual(20);
    expect(line).toMatch(/^[\x20-\x7E]*$/);
  }
}

export const card = (p: Person, at: Date, extra: Partial<ScanInput> = {}): ScanInput => ({
  at, credential: { type: "card", value: p.cardUid! }, person: p, ...extra,
});
export const finger = (p: Person, at: Date, extra: Partial<ScanInput> = {}): ScanInput => ({
  at, credential: { type: "fingerprint", value: "17" }, person: p, ...extra,
});

/** Run a scan and fold its effects into the world. */
export function scan(w: World, input: ScanInput, d: Deps = deps()): { w: World; o: Outcome } {
  const o = processScan(w, input, d);
  expectLcdOk(o);
  return { w: applyEffects(w, o.effects), o };
}

export function verify(w: World, token: string, matchedProfileId: string | null, at: Date, reason?: "timeout" | "no_match" | "sensor_error") {
  const o = processVerification(w, token, { matchedProfileId, reason }, at, byId);
  expectLcdOk(o);
  return { w: applyEffects(w, o.effects), o };
}

/** English 101 opened by Eric at 07:58. */
export function openEnglish(w: World = world(), at = k("07:58")): World {
  const r = scan(w, finger(ERIC, at));
  expect(r.o.result).toBe("SESSION_OPENED");
  return r.w;
}

export const att = (w: World, studentId: string, sessionId = w.sessions[0]?.id) =>
  w.attendance.find((a) => a.sessionId === sessionId && a.studentId === studentId);
