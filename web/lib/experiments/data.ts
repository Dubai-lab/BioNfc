import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll, type Report } from "@/lib/reports/common";
import { fmtDateTime, fmtTime } from "@/lib/time";
import { CURVE_COLORS, experimentResults, attemptState, type Attempt, type AttemptMethod, type AttemptVerification, type ExperimentResults } from "./stats";

export interface RunInfo {
  id: string;
  name: string;
  status: "active" | "completed";
  verify_rate_pct: number;
  notes: string | null;
  started_at: string;
  ended_at: string | null;
  session: { id: string; date: string; course: string } | null;
}

export interface AttemptRow extends Attempt {
  ownerId: string | null;
  ownerName: string | null;
  actualName: string | null;
  note: string | null;
}

export interface RunData {
  run: RunInfo;
  attempts: AttemptRow[];
  results: ExperimentResults;
}

type SessionEmbed = { id: string; session_date: string; courses: { code: string; name: string } | null } | null;

export const RUN_SELECT = "id, name, status, verify_rate_pct, notes, started_at, ended_at, class_sessions:session_id(id, session_date, courses(code, name))";

export function toRunInfo(r: Record<string, unknown>): RunInfo {
  const s = r.class_sessions as SessionEmbed;
  return {
    id: r.id as string,
    name: r.name as string,
    status: r.status as RunInfo["status"],
    verify_rate_pct: r.verify_rate_pct as number,
    notes: (r.notes as string | null) ?? null,
    started_at: r.started_at as string,
    ended_at: (r.ended_at as string | null) ?? null,
    session: s ? { id: s.id, date: s.session_date, course: s.courses ? `${s.courses.code} ${s.courses.name}` : "Class" } : null,
  };
}

export async function getRunData(db: SupabaseClient, id: string): Promise<RunData | null> {
  const { data: run, error } = await db.from("experiment_runs").select(RUN_SELECT).eq("id", id).maybeSingle();
  if (error) throw new Error(`experiment run: ${error.message}`);
  if (!run) return null;

  const rows = await fetchAll<{
    id: string; card_uid: string; is_shared: boolean; scan_event_id: string | null; method: AttemptMethod | null;
    verification: AttemptVerification | null; detected: boolean | null; duration_ms: number | null; attempted_at: string; note: string | null; card_owner_id: string | null;
    owner: { full_name: string } | null; actual: { full_name: string } | null;
  }>(
    () => db
      .from("experiment_attempts")
      .select("id, card_uid, is_shared, scan_event_id, method, verification, detected, duration_ms, attempted_at, note, card_owner_id, owner:card_owner_id(full_name), actual:actual_person_id(full_name)")
      .eq("run_id", id)
      .order("attempted_at")
      .order("id"),
    "experiment attempts",
  );
  const attempts: AttemptRow[] = rows.map((a) => ({
    id: a.id, cardUid: a.card_uid, isShared: a.is_shared, scanEventId: a.scan_event_id, method: a.method, verification: a.verification,
    detected: a.detected, durationMs: a.duration_ms, attemptedAt: a.attempted_at, note: a.note,
    ownerId: a.card_owner_id, ownerName: a.owner?.full_name ?? null, actualName: a.actual?.full_name ?? null,
  }));
  const info = toRunInfo(run);
  return { run: info, attempts, results: experimentResults(attempts, info.verify_rate_pct) };
}

// ---------------------------------------------------------------------------
// wording shared by the page, the CSV and the PDF
// ---------------------------------------------------------------------------

export const METHOD_LABEL: Record<AttemptMethod, string> = {
  card: "Card only",
  card_fingerprint: "Card + fingerprint",
  fingerprint: "Fingerprint only",
};

export const VERIFICATION_LABEL: Record<AttemptVerification, string> = {
  not_required: "Not asked",
  passed: "Passed",
  failed: "Wrong finger",
  timeout: "No finger",
};

export const pct1 = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`);
export const secs = (x: number | null) => (x === null ? "—" : `${x.toFixed(1)} s`);

export function outcomeText(a: Attempt): string {
  const state = attemptState(a);
  if (state === "planned") return "Planned, not tapped yet";
  if (state === "waiting") return "Waiting for the finger";
  if (a.isShared) return a.detected ? "Detected" : "Not detected";
  if (a.method === "card_fingerprint" && a.detected) return "False alarm";
  return "Accepted";
}

/** The run as a Report: the same shape the other reports export to CSV and PDF. */
export function experimentReport(d: RunData): Report {
  const { run, results: r } = d;
  const p = run.verify_rate_pct;
  const sharedLine = r.shared.attempts
    ? `${r.shared.detected} of ${r.shared.attempts} (${pct1(r.shared.rate)}; 95% CI ${pct1(r.shared.ci!.low)} to ${pct1(r.shared.ci!.high)})`
    : "No shared-card attempts yet";
  return {
    kind: "experiment",
    title: run.name,
    description:
      `Proxy detection test at a ${p}% random verification rate. ` +
      `${run.session ? `Class: ${run.session.course}, ${run.session.date}. ` : "All classes during the run. "}` +
      `Started ${fmtDateTime(run.started_at)}${run.ended_at ? `, ended ${fmtDateTime(run.ended_at)}` : " (still running)"}.`,
    summary: [
      ["Shared-card attempts", String(r.shared.attempts)],
      ["Detected (suspected proxy)", sharedLine],
      ["Not detected", String(r.shared.notDetected)],
      ["Expected per attempt", `${p}% (the configured rate)`],
      ["Cards caught at least once", `${r.cardsCaught} of ${r.cards.length} (expected ${r.expectedCardsCaught.toFixed(1)})`],
      ["Verification rate applied", `${pct1(r.appliedRate)} of ${r.cardTaps} card taps`],
      ["False alarms", `${r.genuine.falseAlarms} of ${r.genuine.verified} genuine verifications (${pct1(r.genuine.falseAlarmRate)})`],
      ...r.timing.map((t) => [`Avg time, ${METHOD_LABEL[t.method].toLowerCase()}`, t.timed ? `${secs(t.avgSeconds)} (${t.timed} timed)` : "—"] as [string, string]),
    ],
    chart: {
      title: "Chance a shared card is caught",
      xLabel: "Times the same card is shared (n)",
      yLabel: "Probability of at least one detection",
      series: [
        { name: `Expected, p = ${p}%`, color: CURVE_COLORS.expected, dashed: true, points: r.curve.map((c) => ({ x: c.n, y: c.expected })) },
        ...(r.shared.rate === null ? [] : [{
          name: `Measured, ${pct1(r.shared.rate)}`, color: CURVE_COLORS.measured,
          points: r.curve.map((c) => ({ x: c.n, y: c.measured! })),
        }]),
      ],
    },
    tables: [
      {
        title: "Detection probability by number of shares",
        columns: ["Shares (n)", `Expected 1-(1-p)^n, p = ${p}%`, "Using the measured rate"],
        rows: r.curve.map((c) => [c.n, pct1(c.expected), pct1(c.measured)]),
        numeric: [0, 1, 2],
      },
      {
        title: "Shared cards",
        columns: ["Card", "Times shared", "Detections", "First caught on use", "Expected"],
        rows: r.cards.map((c) => [c.cardUid, c.uses, c.detections, c.firstCaughtAt ?? "never", pct1(c.expected)]),
        numeric: [1, 2, 3, 4],
      },
      {
        title: "Time per student",
        columns: ["Method", "Attempts", "Timed", "Average"],
        rows: r.timing.map((t) => [METHOD_LABEL[t.method], t.attempts, t.timed, secs(t.avgSeconds)]),
        numeric: [1, 2, 3],
      },
      {
        title: "Attempts",
        columns: ["Time", "Card", "Card owner", "Tapped by", "Shared", "Method", "Verification", "Seconds", "Outcome", "Note"],
        rows: d.attempts.map((a) => [
          fmtTime(a.attemptedAt), a.cardUid, a.ownerName ?? "—", a.actualName ?? "—", a.isShared ? "yes" : "no",
          a.method ? METHOD_LABEL[a.method] : "—", a.verification ? VERIFICATION_LABEL[a.verification] : "—",
          a.durationMs === null ? "—" : (a.durationMs / 1000).toFixed(1), outcomeText(a), a.note ?? "",
        ]),
        numeric: [7],
      },
    ],
    notes: [
      "A shared-card attempt is a card tapped by someone who is not its owner. It counts as detected when the device asked for a fingerprint and the finger did not match the owner, or no finger came before the time limit.",
      "Expected values use 1 - (1 - p)^n: the chance that a card shared n times is asked for a fingerprint at least once at random rate p. Rapid-tap and flagged-card checks can only raise the measured rate above it.",
      "A false alarm is a card owner's own tap that was asked for a fingerprint and failed (wrong finger or no finger in time).",
      "Time per student: card only = the card read; card + fingerprint = the card read plus the time to place the finger; fingerprint only = capture and search.",
      "The 95% confidence interval (Wilson) shows how far the measured rate can move with this few attempts.",
    ],
  };
}
