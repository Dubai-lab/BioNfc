import { describe, expect, it } from "vitest";
import { attemptState, detectionProbability, experimentResults, wilson, type Attempt } from "../stats";
import { planSync, resolveScan, type ExistingAttempt, type RunScan } from "../resolve";

let seq = 0;
const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 6, min)).toISOString();
function attempt(p: Partial<Attempt>): Attempt {
  seq++;
  return {
    id: `a${String(seq).padStart(3, "0")}`, cardUid: "AAAA0001", isShared: false, scanEventId: `s${seq}`, method: "card",
    verification: "not_required", detected: false, durationMs: 1000, attemptedAt: at(seq), ...p,
  };
}
const shared = (cardUid: string, detected: boolean, extra: Partial<Attempt> = {}) =>
  attempt({ cardUid, isShared: true, method: detected ? "card_fingerprint" : "card", verification: detected ? "failed" : "not_required", detected, ...extra });

describe("detection probability", () => {
  it("matches the numbers in the proposal (p = 0.2)", () => {
    expect(detectionProbability(0.2, 1)).toBeCloseTo(0.2);
    expect(detectionProbability(0.2, 5)).toBeCloseTo(0.672, 3);
    expect(detectionProbability(0.2, 10)).toBeCloseTo(0.893, 3);
  });
  it("is 0 at p = 0 and 1 at p = 1", () => {
    expect(detectionProbability(0, 7)).toBe(0);
    expect(detectionProbability(1, 1)).toBe(1);
  });
});

describe("wilson interval", () => {
  it("is null without data and brackets the observed rate", () => {
    expect(wilson(0, 0)).toBeNull();
    const ci = wilson(2, 10)!;
    expect(ci.low).toBeLessThan(0.2);
    expect(ci.high).toBeGreaterThan(0.2);
    expect(ci.low).toBeCloseTo(0.057, 2);
    expect(ci.high).toBeCloseTo(0.51, 2);
  });
  it("stays inside 0..1 at the extremes", () => {
    expect(wilson(0, 5)!.low).toBe(0);
    expect(wilson(5, 5)!.high).toBe(1);
  });
});

describe("attempt state", () => {
  it("planned, waiting for the finger, done", () => {
    expect(attemptState({ scanEventId: null, method: null, verification: null })).toBe("planned");
    expect(attemptState({ scanEventId: "s", method: "card_fingerprint", verification: null })).toBe("waiting");
    expect(attemptState({ scanEventId: "s", method: "card_fingerprint", verification: "timeout" })).toBe("done");
    expect(attemptState({ scanEventId: "s", method: "card", verification: "not_required" })).toBe("done");
  });
});

describe("experiment results", () => {
  it("counts detections, false alarms and the applied rate", () => {
    const attempts = [
      shared("C1", false), shared("C1", false), shared("C1", true),
      shared("C2", false),
      attempt({}), attempt({}),
      attempt({ method: "card_fingerprint", verification: "passed", detected: false }),
      attempt({ method: "card_fingerprint", verification: "timeout", detected: true }), // false alarm
      attempt({ method: "fingerprint", verification: "passed", detected: false, durationMs: 2500 }),
      attempt({ scanEventId: null, method: null, verification: null, detected: null, isShared: true, cardUid: "C3" }), // planned
      attempt({ cardUid: "C4", isShared: true, method: "card_fingerprint", verification: null, detected: null }), // waiting
    ];
    const r = experimentResults(attempts, 20);
    expect(r.counts).toEqual({ total: 11, done: 9, planned: 1, waiting: 1 });
    expect(r.shared).toMatchObject({ attempts: 4, detected: 1, notDetected: 3, rate: 0.25 });
    expect(r.genuine).toEqual({ cardAttempts: 4, verified: 2, falseAlarms: 1, falseAlarmRate: 0.5 });
    // 3 of 8 card taps asked for a finger; the fingerprint-only scan is not a card tap
    expect(r.cardTaps).toBe(8);
    expect(r.appliedRate).toBeCloseTo(3 / 8);
  });

  it("groups shared uses per card, in time order, against 1 − (1 − p)^n", () => {
    const attempts = [shared("C1", false), shared("C2", false), shared("C1", true), shared("C1", false)];
    const r = experimentResults(attempts, 20);
    const c1 = r.cards.find((c) => c.cardUid === "C1")!;
    expect(c1).toMatchObject({ uses: 3, detections: 1, firstCaughtAt: 2 });
    expect(c1.expected).toBeCloseTo(1 - 0.8 ** 3);
    expect(r.cards.find((c) => c.cardUid === "C2")!.firstCaughtAt).toBeNull();
    expect(r.cardsCaught).toBe(1);
    expect(r.expectedCardsCaught).toBeCloseTo(1 - 0.8 ** 3 + 0.2);
  });

  it("averages seconds per method and ignores attempts without a duration", () => {
    const attempts = [
      attempt({ durationMs: 800 }), attempt({ durationMs: 1200 }), attempt({ durationMs: null }),
      attempt({ method: "card_fingerprint", verification: "passed", durationMs: 4000 }),
      attempt({ method: "fingerprint", verification: "passed", durationMs: 2000 }),
    ];
    const t = Object.fromEntries(experimentResults(attempts, 20).timing.map((x) => [x.method, x]));
    expect(t.card).toMatchObject({ attempts: 3, timed: 2, avgSeconds: 1 });
    expect(t.card_fingerprint.avgSeconds).toBe(4);
    expect(t.fingerprint.avgSeconds).toBe(2);
  });

  it("draws the expected curve, and the measured one only once there are shared attempts", () => {
    const empty = experimentResults([attempt({})], 20);
    expect(empty.curve).toHaveLength(10);
    expect(empty.curve[4].expected).toBeCloseTo(0.672, 3);
    expect(empty.curve.every((c) => c.measured === null)).toBe(true);
    expect(empty.shared.rate).toBeNull();
    const some = experimentResults([shared("C1", true), shared("C2", false)], 20);
    expect(some.curve[0].measured).toBeCloseTo(0.5);
    expect(some.curve[1].measured).toBeCloseTo(0.75);
  });
});

// ---------------------------------------------------------------------------------------------- sync

const scan = (p: Partial<RunScan>): RunScan => ({
  id: "e1", credentialType: "card", credentialValue: "AAAA0001", profileId: "owner", result: "CHECKED_IN", durationMs: 300, at: at(10), ...p,
});

describe("resolveScan", () => {
  it("card only, fingerprint only", () => {
    expect(resolveScan(scan({}))).toEqual({ method: "card", verification: "not_required", detected: false, durationMs: 300 });
    expect(resolveScan(scan({ credentialType: "fingerprint", credentialValue: "17", durationMs: 1400 })))
      .toEqual({ method: "fingerprint", verification: "passed", detected: false, durationMs: 1400 });
  });
  it("card + fingerprint: waiting, passed, wrong finger, timeout; time = tap + finger", () => {
    expect(resolveScan(scan({ result: "VERIFY_REQUIRED" }))).toMatchObject({ method: "card_fingerprint", verification: null, detected: null });
    expect(resolveScan(scan({ result: "VERIFY_REQUIRED", verify: { verification: "passed", durationMs: 3000 } })))
      .toEqual({ method: "card_fingerprint", verification: "passed", detected: false, durationMs: 3300 });
    expect(resolveScan(scan({ result: "VERIFY_REQUIRED", verify: { verification: "failed", durationMs: 2000 } })).detected).toBe(true);
    // the device never answered: expired on the server, no finger time to add
    expect(resolveScan(scan({ result: "VERIFY_REQUIRED", verify: { verification: "timeout", durationMs: null } })))
      .toEqual({ method: "card_fingerprint", verification: "timeout", detected: true, durationMs: null });
  });
});

describe("planSync", () => {
  const planned = (id: string, cardUid: string, min: number): ExistingAttempt => ({ id, cardUid, scanEventId: null, method: null, verification: null, attemptedAt: at(min) });

  it("a planned shared tap takes the next tap of that card; other scans become genuine attempts", () => {
    const plan = planSync(
      [planned("p1", "AAAA0001", 1)],
      [scan({ id: "e2", credentialValue: "BBBB0002", at: at(5) }), scan({ id: "e3", at: at(6) }), scan({ id: "e4", at: at(7) })],
    );
    expect(plan.fill).toEqual([expect.objectContaining({ attemptId: "p1", scanId: "e3" })]);
    expect(plan.insert.map((i) => i.scan.id)).toEqual(["e2", "e4"]);
  });

  it("two plans for the same card fill in order", () => {
    const plan = planSync([planned("p2", "AAAA0001", 2), planned("p1", "AAAA0001", 1)], [scan({ id: "e1", at: at(5) }), scan({ id: "e2", at: at(6) })]);
    expect(plan.fill.map((f) => [f.attemptId, f.scanId])).toEqual([["p1", "e1"], ["p2", "e2"]]);
  });

  it("ignores refused scans and scans already linked; a fingerprint scan never fills a card plan", () => {
    const plan = planSync(
      [planned("p1", "AAAA0001", 1), { id: "x", cardUid: "AAAA0001", scanEventId: "done", method: "card", verification: "not_required", attemptedAt: at(0) }],
      [
        scan({ id: "done" }),
        scan({ id: "r", result: "REJECTED" }),
        scan({ id: "dup", result: "ALREADY_DONE" }),
        scan({ id: "fp", credentialType: "fingerprint", credentialValue: "17" }),
      ],
    );
    expect(plan.fill).toEqual([]);
    expect(plan.insert.map((i) => i.scan.id)).toEqual(["fp"]);
    expect(plan.update).toEqual([]);
  });

  it("updates an attempt once its fingerprint answer arrives", () => {
    const waiting: ExistingAttempt = { id: "w", cardUid: "AAAA0001", scanEventId: "e1", method: "card_fingerprint", verification: null, attemptedAt: at(1) };
    expect(planSync([waiting], [scan({ id: "e1", result: "VERIFY_REQUIRED" })]).update).toEqual([]);
    const plan = planSync([waiting], [scan({ id: "e1", result: "VERIFY_REQUIRED", verify: { verification: "timeout", durationMs: 10_000 } })]);
    expect(plan.update).toEqual([{ attemptId: "w", resolution: { method: "card_fingerprint", verification: "timeout", detected: true, durationMs: 10_300 } }]);
  });
});
