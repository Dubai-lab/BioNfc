/**
 * Experiment results (CLAUDE.md section 10). Pure: takes the attempts of one run
 * and the configured verification rate, returns every number the results page,
 * the CSV and the PDF show. No database, no framework, fully unit-tested.
 */

/** Chart colours, validated for colour-blind separation (the expected line is also dashed). */
export const CURVE_COLORS = { expected: "#1a8a5e", measured: "#a16207" } as const;

export type AttemptMethod = "card" | "card_fingerprint" | "fingerprint";
export type AttemptVerification = "not_required" | "passed" | "failed" | "timeout";

export interface Attempt {
  id: string;
  cardUid: string;
  isShared: boolean;
  /** null = planned in advance, not tapped yet */
  scanEventId: string | null;
  method: AttemptMethod | null;
  verification: AttemptVerification | null;
  detected: boolean | null;
  durationMs: number | null;
  attemptedAt: string;
}

export type AttemptState = "planned" | "waiting" | "done";

/** planned = no tap yet; waiting = card tapped, the fingerprint answer has not arrived; done = final. */
export function attemptState(a: Pick<Attempt, "scanEventId" | "method" | "verification">): AttemptState {
  if (!a.scanEventId || !a.method) return "planned";
  if (a.method === "card_fingerprint" && !a.verification) return "waiting";
  return "done";
}

/** Probability that a card shared n times is caught at least once, at verification rate p (0..1). */
export const detectionProbability = (p: number, n: number) => 1 - Math.pow(1 - p, n);

/** Wilson score interval (95%) for k successes out of n. Honest for the small samples of a class test. */
export function wilson(k: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (n === 0) return null;
  const phat = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (phat + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((phat * (1 - phat)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export interface MethodTiming {
  method: AttemptMethod;
  attempts: number;
  /** attempts that carry a duration */
  timed: number;
  avgSeconds: number | null;
}

export interface SharedCard {
  cardUid: string;
  uses: number;
  detections: number;
  /** 1-based: on which shared use the card was first caught (null = never) */
  firstCaughtAt: number | null;
  /** 1 − (1 − p)^uses */
  expected: number;
}

export interface CurvePoint {
  n: number;
  expected: number;
  /** same formula with the measured per-attempt detection rate (null when there are no shared attempts) */
  measured: number | null;
}

export interface ExperimentResults {
  p: number;
  counts: { total: number; done: number; planned: number; waiting: number };
  shared: { attempts: number; detected: number; notDetected: number; rate: number | null; ci: { low: number; high: number } | null };
  genuine: { cardAttempts: number; verified: number; falseAlarms: number; falseAlarmRate: number | null };
  /** share of card taps (shared + genuine) that were asked for a fingerprint */
  appliedRate: number | null;
  cardTaps: number;
  timing: MethodTiming[];
  cards: SharedCard[];
  expectedCardsCaught: number;
  cardsCaught: number;
  curve: CurvePoint[];
}

const METHODS: AttemptMethod[] = ["card", "card_fingerprint", "fingerprint"];
const byTime = (a: Attempt, b: Attempt) => a.attemptedAt.localeCompare(b.attemptedAt) || a.id.localeCompare(b.id);

export function experimentResults(attempts: Attempt[], verifyRatePct: number, curveTo = 10): ExperimentResults {
  const p = Math.min(1, Math.max(0, verifyRatePct / 100));
  const states = attempts.map((a) => attemptState(a));
  const done = attempts.filter((_, i) => states[i] === "done").sort(byTime);

  const cardBased = done.filter((a) => a.method === "card" || a.method === "card_fingerprint");
  const shared = cardBased.filter((a) => a.isShared);
  const sharedDetected = shared.filter((a) => a.detected).length;
  const genuine = cardBased.filter((a) => !a.isShared);
  const genuineVerified = genuine.filter((a) => a.method === "card_fingerprint");
  const falseAlarms = genuineVerified.filter((a) => a.detected).length;
  const rate = shared.length ? sharedDetected / shared.length : null;

  const timing = METHODS.map((method) => {
    const rows = done.filter((a) => a.method === method);
    const timed = rows.filter((a) => a.durationMs !== null && a.durationMs > 0);
    return {
      method,
      attempts: rows.length,
      timed: timed.length,
      avgSeconds: timed.length ? timed.reduce((s, a) => s + a.durationMs!, 0) / timed.length / 1000 : null,
    };
  });

  const groups = new Map<string, Attempt[]>();
  for (const a of shared) groups.set(a.cardUid, [...(groups.get(a.cardUid) ?? []), a]);
  const cards: SharedCard[] = [...groups.entries()]
    .map(([cardUid, uses]) => {
      const first = uses.findIndex((a) => a.detected);
      return {
        cardUid,
        uses: uses.length,
        detections: uses.filter((a) => a.detected).length,
        firstCaughtAt: first === -1 ? null : first + 1,
        expected: detectionProbability(p, uses.length),
      };
    })
    .sort((a, b) => b.uses - a.uses || a.cardUid.localeCompare(b.cardUid));

  return {
    p,
    counts: {
      total: attempts.length,
      done: done.length,
      planned: states.filter((s) => s === "planned").length,
      waiting: states.filter((s) => s === "waiting").length,
    },
    shared: { attempts: shared.length, detected: sharedDetected, notDetected: shared.length - sharedDetected, rate, ci: wilson(sharedDetected, shared.length) },
    genuine: {
      cardAttempts: genuine.length,
      verified: genuineVerified.length,
      falseAlarms,
      falseAlarmRate: genuineVerified.length ? falseAlarms / genuineVerified.length : null,
    },
    appliedRate: cardBased.length ? cardBased.filter((a) => a.method === "card_fingerprint").length / cardBased.length : null,
    cardTaps: cardBased.length,
    timing,
    cards,
    expectedCardsCaught: cards.reduce((s, c) => s + c.expected, 0),
    cardsCaught: cards.filter((c) => c.firstCaughtAt !== null).length,
    curve: Array.from({ length: curveTo }, (_, i) => ({
      n: i + 1,
      expected: detectionProbability(p, i + 1),
      measured: rate === null ? null : detectionProbability(rate, i + 1),
    })),
  };
}
