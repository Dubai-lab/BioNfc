/** Small pure helpers for reading attendance results (the rules engine lives in engine.ts). */
import type { FinalStatus } from "./types";

export type { FinalStatus };

export interface RecordLike {
  final_status: FinalStatus | null;
  override_status: FinalStatus | null;
  suspected_proxy?: boolean;
  proxy_review?: "pending" | "confirmed" | "cleared" | null;
}

/** Status after manual override. */
export const effectiveStatus = (r: RecordLike): FinalStatus | null => r.override_status ?? r.final_status;

/** Present and late count as attended; everything else counts as absent (section 6.5). */
export const countsAsAttended = (s: FinalStatus | null) => s === "present" || s === "late";

export function attendancePct(records: RecordLike[]): number | null {
  const decided = records.filter((r) => effectiveStatus(r) !== null);
  if (decided.length === 0) return null;
  const attended = decided.filter((r) => countsAsAttended(effectiveStatus(r))).length;
  return Math.round((attended / decided.length) * 100);
}

export const STATUS_LABEL: Record<FinalStatus, string> = {
  present: "Present",
  late: "Late",
  no_checkout: "No check-out",
  suspected_proxy: "Suspected proxy",
  absent: "Absent",
};
