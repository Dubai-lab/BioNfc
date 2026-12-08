import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/reports/common";
import { planSync, ATTEMPT_RESULTS, type ExistingAttempt, type RunScan } from "./resolve";
import type { AttemptVerification } from "./stats";

type Db = SupabaseClient;

const chunks = <T,>(xs: T[], n = 150) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * Brings experiment_attempts up to date with the scans tagged with this run:
 * one attempt per student scan, planned shared taps filled, fingerprint answers
 * resolved. Idempotent (unique scan_event_id), so it can run on every page view.
 * Needs the service-role client (it reads the raw scan log of every device).
 */
export async function syncRun(db: Db, runId: string): Promise<{ inserted: number; filled: number; updated: number }> {
  const [attemptRows, eventRows] = await Promise.all([
    fetchAll<{ id: string; card_uid: string; scan_event_id: string | null; method: ExistingAttempt["method"]; verification: AttemptVerification | null; attempted_at: string }>(
      () => db.from("experiment_attempts").select("id, card_uid, scan_event_id, method, verification, attempted_at").eq("run_id", runId).order("id"),
      "experiment attempts",
    ),
    fetchAll<{ id: string; credential_type: "card" | "fingerprint" | null; credential_value: string | null; profile_id: string | null; result: string; duration_ms: number | null; device_time: string | null; received_at: string }>(
      () => db
        .from("scan_events")
        .select("id, credential_type, credential_value, profile_id, result, duration_ms, device_time, received_at")
        .eq("experiment_run_id", runId)
        .eq("kind", "scan")
        .order("id"),
      "experiment scans",
    ),
  ]);

  const attempts: ExistingAttempt[] = attemptRows.map((a) => ({
    id: a.id, cardUid: a.card_uid, scanEventId: a.scan_event_id, method: a.method, verification: a.verification, attemptedAt: a.attempted_at,
  }));
  const done = new Set(attempts.filter((a) => a.scanEventId && (a.method !== "card_fingerprint" || a.verification)).map((a) => a.scanEventId));
  const open = eventRows.filter((e) => !done.has(e.id) && e.profile_id && e.credential_type && e.credential_value && ATTEMPT_RESULTS.has(e.result));
  if (open.length === 0) return { inserted: 0, filled: 0, updated: 0 };

  // only students take part; instructors open and close the class
  const ids = [...new Set(open.map((e) => e.profile_id!))];
  const students = new Set<string>();
  const cardOf = new Map<string, string>();
  for (const part of chunks(ids)) {
    const [{ data: profs, error: pErr }, { data: cards, error: cErr }] = await Promise.all([
      db.from("profiles").select("id").in("id", part).eq("role", "student"),
      db.from("cards").select("uid, profile_id").in("profile_id", part).eq("active", true),
    ]);
    if (pErr) throw new Error(`experiment profiles: ${pErr.message}`);
    if (cErr) throw new Error(`experiment cards: ${cErr.message}`);
    for (const p of profs ?? []) students.add(p.id);
    for (const c of cards ?? []) cardOf.set(c.profile_id, c.uid);
  }
  const scansOpen = open.filter((e) => students.has(e.profile_id!));

  // the fingerprint answer for card taps that asked for one: scan → pending token → verify log row
  const verifyOf = new Map<string, { verification: AttemptVerification | null; durationMs: number | null }>();
  const asked = scansOpen.filter((e) => e.result === "VERIFY_REQUIRED").map((e) => e.id);
  for (const part of chunks(asked)) {
    const { data: pend, error } = await db.from("pending_verifications").select("token, scan_event_id").in("scan_event_id", part);
    if (error) throw new Error(`experiment pending: ${error.message}`);
    const tokens = (pend ?? []).map((p) => p.token as string);
    if (tokens.length === 0) continue;
    const { data: answers, error: aErr } = await db
      .from("scan_events")
      .select("duration_ms, details")
      .eq("kind", "verify")
      .in("details->>verify_token", tokens);
    if (aErr) throw new Error(`experiment answers: ${aErr.message}`);
    const byToken = new Map(
      (answers ?? []).map((a) => {
        const d = a.details as { verify_token?: string; verification?: AttemptVerification | null };
        return [d.verify_token, { verification: d.verification ?? null, durationMs: a.duration_ms as number | null }] as const;
      }),
    );
    for (const p of pend ?? []) {
      const answer = byToken.get(p.token as string);
      if (answer) verifyOf.set(p.scan_event_id as string, answer);
    }
  }

  const scans: RunScan[] = scansOpen.map((e) => ({
    id: e.id,
    credentialType: e.credential_type!,
    credentialValue: e.credential_value!,
    profileId: e.profile_id!,
    result: e.result,
    durationMs: e.duration_ms,
    at: e.device_time ?? e.received_at,
    verify: verifyOf.get(e.id) ?? null,
  }));
  const plan = planSync(attempts, scans);

  const res = (r: (typeof plan.insert)[number]["resolution"]) => ({
    method: r.method, verification: r.verification, detected: r.detected, duration_ms: r.durationMs,
  });

  if (plan.insert.length) {
    const rows = plan.insert.map(({ scan, resolution }) => ({
      run_id: runId,
      card_uid: scan.credentialType === "card" ? scan.credentialValue : (cardOf.get(scan.profileId) ?? `slot ${scan.credentialValue}`),
      card_owner_id: scan.profileId,
      actual_person_id: scan.profileId,
      is_shared: false,
      scan_event_id: scan.id,
      attempted_at: scan.at,
      ...res(resolution),
    }));
    const { error } = await db.from("experiment_attempts").upsert(rows, { onConflict: "scan_event_id", ignoreDuplicates: true });
    if (error) throw new Error(`experiment insert: ${error.message}`);
  }
  for (const f of plan.fill) {
    const { error } = await db
      .from("experiment_attempts")
      .update({ scan_event_id: f.scanId, attempted_at: f.at, ...res(f.resolution) })
      .eq("id", f.attemptId)
      .is("scan_event_id", null);
    // 23505: another sync linked this scan a moment ago; the next view shows it
    if (error && error.code !== "23505") throw new Error(`experiment fill: ${error.message}`);
  }
  for (const u of plan.update) {
    const { error } = await db.from("experiment_attempts").update(res(u.resolution)).eq("id", u.attemptId);
    if (error) throw new Error(`experiment update: ${error.message}`);
  }
  return { inserted: plan.insert.length, filled: plan.fill.length, updated: plan.update.length };
}
