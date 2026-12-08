/**
 * Turns logged scan events of an experiment run into attempt rows. Pure, so the
 * matching rules (which scan is an attempt, which planned shared tap it fills,
 * what its outcome is) are unit-tested.
 */
import type { AttemptMethod, AttemptVerification } from "./stats";

/** A student's scan from scan_events (kind = 'scan', tagged with the run). */
export interface RunScan {
  id: string;
  credentialType: "card" | "fingerprint";
  credentialValue: string;
  profileId: string;
  result: string;
  durationMs: number | null;
  at: string;
  /** for VERIFY_REQUIRED: the answer to the fingerprint request, once it exists */
  verify?: { verification: AttemptVerification | null; durationMs: number | null } | null;
}

export interface Resolution {
  method: AttemptMethod;
  verification: AttemptVerification | null;
  detected: boolean | null;
  durationMs: number | null;
}

/** Scans that put (or would put) a student on the register. Refusals are not attempts. */
export const ATTEMPT_RESULTS = new Set(["CHECKED_IN", "CHECKED_OUT", "VERIFY_REQUIRED"]);

export function resolveScan(s: RunScan): Resolution {
  if (s.credentialType === "fingerprint") {
    return { method: "fingerprint", verification: "passed", detected: false, durationMs: s.durationMs };
  }
  if (s.result !== "VERIFY_REQUIRED") {
    return { method: "card", verification: "not_required", detected: false, durationMs: s.durationMs };
  }
  const v = s.verify?.verification ?? null;
  if (!v) return { method: "card_fingerprint", verification: null, detected: null, durationMs: null };
  // seconds per student = the card tap plus the time to place the finger
  const total = s.durationMs !== null && s.verify?.durationMs != null ? s.durationMs + s.verify.durationMs : null;
  return { method: "card_fingerprint", verification: v, detected: v === "failed" || v === "timeout", durationMs: total };
}

export interface ExistingAttempt {
  id: string;
  cardUid: string;
  scanEventId: string | null;
  method: AttemptMethod | null;
  verification: AttemptVerification | null;
  attemptedAt: string;
}

export type SyncPlan = {
  /** fill a planned shared attempt with the scan that carried it out */
  fill: { attemptId: string; scanId: string; resolution: Resolution; at: string }[];
  /** a scan nobody planned: the card owner's own tap (or a fingerprint-only scan) */
  insert: { scan: RunScan; resolution: Resolution }[];
  /** a card tap that was waiting for the fingerprint answer, now known */
  update: { attemptId: string; resolution: Resolution }[];
};

/**
 * Planned shared taps are filled first come, first served: the first unlinked tap of
 * that card after the plan. The caller syncs before planning, so an earlier tap of
 * the same card is already linked to its own attempt and cannot be taken.
 */
export function planSync(attempts: ExistingAttempt[], scans: RunScan[]): SyncPlan {
  const linked = new Map(attempts.filter((a) => a.scanEventId).map((a) => [a.scanEventId!, a]));
  const planned = attempts
    .filter((a) => !a.scanEventId)
    .sort((a, b) => a.attemptedAt.localeCompare(b.attemptedAt));
  const plan: SyncPlan = { fill: [], insert: [], update: [] };

  for (const s of [...scans].sort((a, b) => a.at.localeCompare(b.at))) {
    if (!ATTEMPT_RESULTS.has(s.result)) continue;
    const resolution = resolveScan(s);
    const existing = linked.get(s.id);
    if (existing) {
      if (existing.method === "card_fingerprint" && !existing.verification && resolution.verification) {
        plan.update.push({ attemptId: existing.id, resolution });
      }
      continue;
    }
    const i = s.credentialType === "card" ? planned.findIndex((a) => a.cardUid === s.credentialValue) : -1;
    if (i !== -1) {
      plan.fill.push({ attemptId: planned[i].id, scanId: s.id, resolution, at: s.at });
      planned.splice(i, 1);
    } else {
      plan.insert.push({ scan: s, resolution });
    }
  }
  return plan;
}
