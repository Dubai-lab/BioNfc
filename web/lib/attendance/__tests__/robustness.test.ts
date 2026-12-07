import { describe, expect, it } from "vitest";
import { liveDeps } from "../random";
import { processInstructorAction, processVerification, runScheduledChecks, applyEffects } from "../engine";
import type { Outcome } from "../types";
import { ALINE, byId, DIANE, ERIC, expectLcdOk, GRACE, JEAN, k, KEVIN, PAUL, scan, world } from "./fixtures";

describe("live random source", () => {
  it("is crypto-based and asks ~20% of the time (20 000 draws, ±1.5 points)", () => {
    const n = 20_000;
    let hits = 0;
    for (let i = 0; i < n; i++) if (liveDeps.randomInt(100) < 20) hits++;
    expect(hits / n).toBeGreaterThan(0.185);
    expect(hits / n).toBeLessThan(0.215);
  });

  it("produces unique ids", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => liveDeps.newId()));
    expect(ids.size).toBe(1000);
  });
});

describe("fuzz: random days never break the engine", () => {
  // small deterministic PRNG so failures are reproducible
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

  it("3 000 random scans: no throw, every LCD fits, at most one record per student and session", () => {
    const people = [ERIC, DIANE, JEAN, ALINE, KEVIN, PAUL, GRACE, null];
    let w = world();
    let minute = 7 * 60 + 40;
    const deps = { randomInt: (m: number) => Math.floor(rnd() * m), newId: (() => { let i = 0; return () => `f${++i}`; })() };

    for (let i = 0; i < 3000; i++) {
      minute += rnd() < 0.7 ? 0 : 1;
      if (minute > 14 * 60) minute = 7 * 60 + 40;
      const at = k(`${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:${String(Math.floor(rnd() * 60)).padStart(2, "0")}`);
      const who = pick(people);
      let o: Outcome;
      const roll = rnd();
      if (roll < 0.08 && who) {
        o = processInstructorAction(w, { at, person: who, action: pick(["set_checkout", "high_security", "close"] as const), value: pick(["1200", "0930", "2599", "1300"]) });
      } else if (roll < 0.15) {
        for (const e of runScheduledChecks(w, at)) w = applyEffects(w, [e]);
        continue;
      } else {
        o = scan(w, { at, person: who, credential: { type: rnd() < 0.7 ? "card" : "fingerprint", value: who?.cardUid ?? "0BADCAFE" }, keypadInput: pick([undefined, "101", "7"]) }, deps).o;
        if (o.verify) {
          w = applyEffects(w, o.effects);
          o = processVerification(w, o.verify.token, { matchedProfileId: pick(["jean", "aline", null]), reason: pick([undefined, "timeout", "no_match"]) }, new Date(at.getTime() + rnd() * 20_000), byId);
        }
      }
      expectLcdOk(o);
      w = applyEffects(w, o.effects);
    }

    const keys = w.attendance.map((a) => `${a.sessionId}/${a.studentId}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const a of w.attendance) {
      if (a.checkOutAt) expect(a.checkInAt).not.toBeNull();
      expect(a.studentId).not.toBe("paul"); // never enrolled
    }
    expect(w.sessions.length).toBeGreaterThan(0);
  });
});
