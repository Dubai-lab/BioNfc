import "server-only";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import {
  applyEffects, autoCloseDue, processInstructorAction, processScan, processVerification, replayOfflineBatch, type OfflineEvent,
} from "@/lib/attendance/engine";
import { liveDeps } from "@/lib/attendance/random";
import type { AlertEffect, Effect, Outcome, Person, World } from "@/lib/attendance/types";
import { kigaliDate } from "@/lib/time";
import { proxyAlertEmail, queueEmail } from "@/lib/mail";
import type { DeviceCtx } from "./auth";
import { DeviceError } from "./http";
import { persistEffects } from "./persist";
import { offlineEventSchema, type OfflineEventBody } from "./schemas";
import { loadWorld, peopleByIds, personByCard, personBySlot } from "./world";

type Db = SupabaseClient;

/** What the device receives for scan / verify / instructor action (section 7). */
export function deviceResponse(o: Outcome) {
  return {
    result: o.result,
    ...(o.reason ? { reason: o.reason } : {}),
    lcd: o.lcd,
    led: o.led,
    beep: o.beep,
    ...(o.sessionId ? { session_id: o.sessionId } : {}),
    ...(o.verify ? { verify_token: o.verify.token, verify_timeout_s: o.verify.timeoutS } : {}),
  };
}

// ---------------------------------------------------------------------------
// idempotency: claim the event_id first
// ---------------------------------------------------------------------------

type Claim = { claimed: true; rowId: string } | { claimed: false; response: Record<string, unknown> };

async function claimEvent(db: Db, ctx: DeviceCtx, eventId: string, kind: "scan" | "verify" | "instructor_action"): Promise<Claim> {
  const { data, error } = await db
    .from("scan_events")
    .insert({ event_id: eventId, device_id: ctx.device.id, kind, result: "PROCESSING", received_at: ctx.now.toISOString() })
    .select("id")
    .single();
  if (!error) return { claimed: true, rowId: data.id };
  if (error.code !== "23505") throw new Error(`claim event: ${error.message}`);

  const { data: prev, error: pErr } = await db.from("scan_events").select("result, device_id, details").eq("event_id", eventId).single();
  if (pErr) throw new Error(`read event: ${pErr.message}`);
  if (prev.device_id !== ctx.device.id) throw new DeviceError("event_id_conflict", "This event_id was already used by another device", 409);
  if (prev.result === "PROCESSING") throw new DeviceError("event_in_progress", "This event is still being processed; retry in a moment", 409);
  const stored = (prev.details as { response?: Record<string, unknown> } | null)?.response;
  return { claimed: false, response: { ...(stored ?? { result: prev.result }), duplicate: true } };
}

/** On failure the claim is removed (whatever state it reached) so the device's retry is processed again. */
async function releaseEvent(db: Db, rowId: string) {
  const { error } = await db.from("scan_events").delete().eq("id", rowId);
  if (error) console.error("[device-api] release event", error.message);
}

async function finishEvent(db: Db, rowId: string, row: Record<string, unknown>) {
  const { error } = await db.from("scan_events").update(row).eq("id", rowId);
  if (error) throw new Error(`log event: ${error.message}`);
}

/**
 * Writes the outcome's effects and the scan log row. They go in parallel, except when
 * the outcome opens a new session: the log row references it, so it must exist first.
 */
async function persistAndFinish(
  db: Db, effects: Effect[], persist: () => Promise<AlertEffect[]>, rowId: string, row: Record<string, unknown>,
): Promise<AlertEffect[]> {
  if (effects.some((e) => e.type === "session_open")) {
    const alerts = await persist();
    await finishEvent(db, rowId, row);
    return alerts;
  }
  const [alerts] = await Promise.all([persist(), finishEvent(db, rowId, row)]);
  return alerts;
}

// ---------------------------------------------------------------------------
// housekeeping: before every live request, and from the scheduled jobs (lib/jobs/scheduled.ts)
// ---------------------------------------------------------------------------

/** Auto-close overdue classes and time out verifications the device never answered. */
export async function housekeeping(db: Db, place: { deviceId: string; roomId: string | null; now: Date }, world: World): Promise<{ world: World; alerts: AlertEffect[] }> {
  const ctx = { device: { id: place.deviceId, roomId: place.roomId }, now: place.now };
  let w = world;
  const alerts: AlertEffect[] = [];

  for (const o of autoCloseDue(w, ctx.now)) {
    alerts.push(...(await persistEffects(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, actorId: null }, o.effects)));
    w = applyEffects(w, o.effects);
  }

  // A pending verification whose device never answered (power cut, crash) counts as a timeout.
  const expired = w.pending.filter((p) => !p.resolved && p.expiresAt.getTime() < ctx.now.getTime());
  if (expired.length) {
    const people = await peopleByIds(db, expired.map((p) => p.studentId));
    for (const p of expired) {
      const o = processVerification(w, p.token, { matchedProfileId: null, reason: "timeout" }, ctx.now, (id) => people.get(id) ?? null);
      alerts.push(...(await persistEffects(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, actorId: null }, o.effects)));
      w = applyEffects(w, o.effects);
      await db.from("scan_events").insert({
        event_id: randomUUID(), device_id: ctx.device.id, kind: "verify", credential_type: "fingerprint", credential_value: null,
        profile_id: null, session_id: p.sessionId, received_at: ctx.now.toISOString(), result: o.result, reason: "expired",
        verify_reasons: p.reasons,
        details: {
          lcd: o.lcd, note: "No answer from the device before the verification expired",
          verify_token: p.token, expected_profile_id: p.studentId, card_uid: p.cardUid, verification: "timeout",
        },
      });
    }
  }
  return { world: w, alerts };
}

type Experiment = { id: string; session_id: string | null; verify_rate_pct: number } | null;

async function fetchExperiment(db: Db): Promise<Experiment> {
  const { data, error } = await db.from("experiment_runs").select("id, session_id, verify_rate_pct").eq("status", "active").maybeSingle();
  if (error) throw new Error(`experiment: ${error.message}`);
  return data;
}

/** An active experiment applies to every scan, or only to its own session if it names one. */
function experimentFor(exp: Experiment, world: World): { id: string; rate: number } | null {
  if (!exp) return null;
  if (exp.session_id && !world.sessions.some((s) => s.id === exp.session_id)) return null;
  return { id: exp.id, rate: exp.verify_rate_pct };
}

/** Claim the event and read everything else at the same time: one round trip instead of four. */
async function claimAnd<T>(db: Db, ctx: DeviceCtx, eventId: string, kind: "scan" | "verify" | "instructor_action", reads: () => Promise<T>) {
  const [claim, data] = await Promise.allSettled([claimEvent(db, ctx, eventId, kind), reads()]);
  if (claim.status === "rejected") throw claim.reason;
  if (data.status === "rejected") {
    if (claim.value.claimed) await releaseEvent(db, claim.value.rowId);
    throw data.reason;
  }
  return { claim: claim.value, data: data.value };
}


// ---------------------------------------------------------------------------
// notifications (after the response, best effort; alerts are already stored)
// ---------------------------------------------------------------------------

function notifyLater(alerts: AlertEffect[]) {
  const proxies = alerts.filter((a) => a.type === "suspected_proxy" && a.instructorId);
  if (proxies.length === 0) return;
  after(async () => {
    try {
      const db = getAdminSupabase();
      for (const a of proxies) {
        const [{ data: settings }, people, { data: course }] = await Promise.all([
          db.from("settings").select("course_id, email_proxy_alerts").or(`course_id.is.null,course_id.eq.${a.courseId}`),
          peopleByIds(db, [a.instructorId!, a.subjectId!].filter(Boolean)),
          db.from("courses").select("code, name").eq("id", a.courseId).single(),
        ]);
        const override = settings?.find((s) => s.course_id === a.courseId)?.email_proxy_alerts;
        const enabled = override ?? settings?.find((s) => s.course_id === null)?.email_proxy_alerts ?? true;
        const instructor = people.get(a.instructorId!);
        if (!enabled || !instructor) continue;
        const student = a.subjectId ? people.get(a.subjectId) : null;
        const msg = proxyAlertEmail({
          instructorName: instructor.fullName,
          studentName: student?.fullName ?? "A student",
          course: course ? `${course.name} ${course.code}` : "your class",
          when: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Kigali" }).format(new Date()),
          reason: a.message,
        });
        await queueEmail({ to: instructor.email, ...msg });
      }
    } catch (err) {
      console.error("[device-api] proxy email", err);
    }
  });
}

// ---------------------------------------------------------------------------
// endpoints
// ---------------------------------------------------------------------------

export async function handleScan(ctx: DeviceCtx, body: {
  event_id: string; credential: { type: "card" | "fingerprint"; value: string }; device_time?: Date; keypad_input?: string; duration_ms?: number;
}) {
  const db = getAdminSupabase();
  const { claim, data } = await claimAnd(db, ctx, body.event_id, "scan", () =>
    Promise.all([
      loadWorld(db, ctx.device, ctx.now),
      body.credential.type === "card" ? personByCard(db, body.credential.value) : personBySlot(db, ctx.device.id, Number(body.credential.value)),
      fetchExperiment(db),
    ]),
  );
  if (!claim.claimed) return claim.response;
  const [loaded, person, exp] = data;

  try {
    const { world, alerts: hkAlerts } = await housekeeping(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, now: ctx.now }, loaded);
    const experiment = experimentFor(exp, world);

    const outcome = processScan(
      world,
      {
        at: ctx.now, credential: body.credential, person, keypadInput: body.keypad_input,
        forceVerify: ctx.forceVerify, verifyRateOverride: experiment?.rate,
      },
      liveDeps,
    );
    const response = deviceResponse(outcome);
    const alerts = await persistAndFinish(db, outcome.effects, () =>
      persistEffects(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, actorId: person?.id ?? null, scanEventId: claim.rowId }, outcome.effects),
      claim.rowId, {
        credential_type: body.credential.type, credential_value: body.credential.value, profile_id: person?.id ?? null,
        session_id: outcome.sessionId, device_time: body.device_time?.toISOString() ?? null, result: outcome.result,
        reason: outcome.reason ?? null, verify_reasons: outcome.verify?.reasons ?? null, duration_ms: body.duration_ms ?? null,
        kind: person?.role === "instructor" && body.credential.type === "fingerprint" ? "instructor_action" : "scan",
        experiment_run_id: experiment?.id ?? null,
        details: { response, ...(ctx.testClock ? { test_clock: true } : {}), ...(ctx.forceVerify ? { forced: true } : {}) },
      });
    notifyLater([...hkAlerts, ...alerts]);
    return response;
  } catch (err) {
    await releaseEvent(db, claim.rowId);
    throw err;
  }
}

export async function handleVerify(ctx: DeviceCtx, body: {
  event_id: string; verify_token: string; fingerprint_slot: number | null; reason?: "timeout" | "no_match" | "sensor_error"; duration_ms?: number;
}) {
  const db = getAdminSupabase();
  const { claim, data } = await claimAnd(db, ctx, body.event_id, "verify", () =>
    Promise.all([
      loadWorld(db, ctx.device, ctx.now),
      body.fingerprint_slot !== null ? personBySlot(db, ctx.device.id, body.fingerprint_slot) : Promise.resolve(null),
      db
        .from("pending_verifications")
        .select("expected_profile_id, scan_events:scan_event_id(experiment_run_id)")
        .eq("token", body.verify_token)
        .maybeSingle()
        .then(async (r) => {
          if (r.error) throw new Error(`pending: ${r.error.message}`);
          const people = await peopleByIds(db, r.data ? [r.data.expected_profile_id] : []);
          return { people, experimentRunId: (r.data?.scan_events as unknown as { experiment_run_id: string | null } | null)?.experiment_run_id ?? null };
        }),
    ]),
  );
  if (!claim.claimed) return claim.response;
  const [world, matched, { people, experimentRunId }] = data;

  try {
    const pending = world.pending.find((p) => p.token === body.verify_token);
    const outcome = processVerification(
      world, body.verify_token,
      { matchedProfileId: matched?.id ?? null, reason: body.fingerprint_slot === null ? (body.reason ?? "timeout") : body.reason },
      ctx.now, (id) => people.get(id) ?? null,
    );
    const response = deviceResponse(outcome);
    const alerts = await persistAndFinish(db, outcome.effects, () =>
      persistEffects(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, actorId: matched?.id ?? null }, outcome.effects),
      claim.rowId, {
        credential_type: "fingerprint", credential_value: body.fingerprint_slot === null ? null : String(body.fingerprint_slot),
        profile_id: matched?.id ?? null, session_id: outcome.sessionId ?? pending?.sessionId ?? null, result: outcome.result,
        reason: outcome.reason ?? body.reason ?? (outcome.verification && outcome.verification !== "passed" ? outcome.verification : null),
        verify_reasons: pending?.reasons ?? null, duration_ms: body.duration_ms ?? null, experiment_run_id: experimentRunId,
        details: {
          response, verify_token: body.verify_token, expected_profile_id: pending?.studentId ?? null,
          card_uid: pending?.cardUid ?? null, verification: outcome.verification ?? null,
        },
      });
    notifyLater(alerts);
    return response;
  } catch (err) {
    await releaseEvent(db, claim.rowId);
    throw err;
  }
}

export async function handleInstructorAction(ctx: DeviceCtx, body: {
  event_id: string; fingerprint_slot: number; action: "set_checkout" | "high_security" | "close"; value?: string;
}) {
  const db = getAdminSupabase();
  const { claim, data } = await claimAnd(db, ctx, body.event_id, "instructor_action", () =>
    Promise.all([loadWorld(db, ctx.device, ctx.now), personBySlot(db, ctx.device.id, body.fingerprint_slot)]),
  );
  if (!claim.claimed) return claim.response;
  const [loaded, person] = data;

  try {
    const { world, alerts: hkAlerts } = await housekeeping(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, now: ctx.now }, loaded);
    const outcome = processInstructorAction(world, { at: ctx.now, person, action: body.action, value: body.value });
    const response = deviceResponse(outcome);
    const alerts = await persistAndFinish(db, outcome.effects, () =>
      persistEffects(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, actorId: person?.id ?? null }, outcome.effects),
      claim.rowId, {
        credential_type: "fingerprint", credential_value: String(body.fingerprint_slot), profile_id: person?.id ?? null,
        session_id: outcome.sessionId, result: outcome.result, reason: outcome.reason ?? null,
        details: { response, action: body.action, value: body.value ?? null },
      });
    notifyLater([...hkAlerts, ...alerts]);
    return response;
  } catch (err) {
    await releaseEvent(db, claim.rowId);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// offline batch
// ---------------------------------------------------------------------------

export interface BatchItemResult {
  event_id: string | null;
  status: "processed" | "duplicate" | "invalid";
  result?: string;
  reason?: string;
  discrepancies?: string[];
  error?: string;
}

export async function handleBatch(ctx: DeviceCtx, rawEvents: unknown[]) {
  const db = getAdminSupabase();
  const results: BatchItemResult[] = [];
  const valid: OfflineEventBody[] = [];

  for (const raw of rawEvents) {
    const parsed = offlineEventSchema.safeParse(raw);
    if (parsed.success) valid.push(parsed.data);
    else {
      const id = typeof raw === "object" && raw && "event_id" in raw ? String((raw as { event_id: unknown }).event_id) : null;
      const issue = parsed.error.issues[0];
      results.push({ event_id: id, status: "invalid", error: `${issue?.path.join(".")}: ${issue?.message}` });
    }
  }

  // already processed (the device retried after a lost response)
  const ids = valid.map((e) => e.event_id);
  const { data: seen, error: seenErr } = ids.length
    ? await db.from("scan_events").select("event_id, result, reason").in("event_id", ids)
    : { data: [], error: null };
  if (seenErr) throw new Error(`batch dedupe: ${seenErr.message}`);
  const seenMap = new Map((seen ?? []).map((s) => [s.event_id as string, s]));
  const fresh: OfflineEventBody[] = [];
  for (const e of valid) {
    const s = seenMap.get(e.event_id);
    if (s) results.push({ event_id: e.event_id, status: "duplicate", result: s.result, reason: s.reason ?? undefined });
    else if (!fresh.some((f) => f.event_id === e.event_id)) fresh.push(e);
  }
  if (fresh.length === 0) return { results, processed: 0 };

  // resolve every credential once
  const cardOwners = new Map<string, (Person & { email: string }) | null>();
  const slotOwners = new Map<number, (Person & { email: string }) | null>();
  for (const e of fresh) {
    if (e.credential.type === "card" && !cardOwners.has(e.credential.value)) cardOwners.set(e.credential.value, await personByCard(db, e.credential.value));
    if (e.credential.type === "fingerprint") {
      const slot = Number(e.credential.value);
      if (!slotOwners.has(slot)) slotOwners.set(slot, await personBySlot(db, ctx.device.id, slot));
    }
    const vs = e.verify?.fingerprint_slot;
    if (vs != null && !slotOwners.has(vs)) slotOwners.set(vs, await personBySlot(db, ctx.device.id, vs));
  }
  const everyone = new Map<string, Person>();
  for (const p of [...cardOwners.values(), ...slotOwners.values()]) if (p) everyone.set(p.id, p);

  // replay day by day (Kigali dates), oldest first
  fresh.sort((a, b) => a.device_time.getTime() - b.device_time.getTime());
  const byDay = new Map<string, OfflineEventBody[]>();
  for (const e of fresh) {
    const d = kigaliDate(e.device_time);
    byDay.set(d, [...(byDay.get(d) ?? []), e]);
  }

  const allAlerts: AlertEffect[] = [];
  for (const [, dayEvents] of byDay) {
    const world = await loadWorld(db, ctx.device, dayEvents[0].device_time);
    const events: OfflineEvent[] = dayEvents.map((e) => ({
      eventId: e.event_id,
      kind: e.kind,
      deviceTime: e.device_time,
      credential: e.credential,
      person: e.credential.type === "card" ? (cardOwners.get(e.credential.value) ?? null) : (slotOwners.get(Number(e.credential.value)) ?? null),
      keypadInput: e.keypad_input,
      action: e.action,
      value: e.value,
      deviceResult: e.device_result,
      deviceVerify: e.verify
        ? {
            performed: e.verify.performed,
            reasons: e.verify.reasons,
            matchedProfileId: e.verify.fingerprint_slot != null ? (slotOwners.get(e.verify.fingerprint_slot)?.id ?? null) : null,
            reason: e.verify.reason,
            durationMs: e.verify.duration_ms,
          }
        : undefined,
    }));

    const replay = replayOfflineBatch(world, events, { newId: randomUUID }, (id) => everyone.get(id) ?? null);

    for (const r of replay.results) {
      const ev = dayEvents.find((x) => x.event_id === r.eventId)!;
      const person = events.find((x) => x.eventId === r.eventId)!.person;
      if (r.preEffects.length) allAlerts.push(...(await persistEffects(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, actorId: null }, r.preEffects)));
      // pending verifications are created and resolved inside the replay; only their results are stored
      const effects = r.outcome.effects.filter((e) => e.type !== "pending_create" && e.type !== "pending_resolve");
      allAlerts.push(...(await persistEffects(db, { deviceId: ctx.device.id, roomId: ctx.device.roomId, actorId: person?.id ?? null }, effects)));

      const { error } = await db.from("scan_events").upsert(
        {
          event_id: ev.event_id, device_id: ctx.device.id, kind: ev.kind === "instructor_action" || person?.role === "instructor" ? "instructor_action" : "scan",
          credential_type: ev.credential.type, credential_value: ev.credential.value, profile_id: person?.id ?? null,
          session_id: r.outcome.sessionId, device_time: ev.device_time.toISOString(), received_at: ev.device_time.toISOString(),
          result: r.outcome.result, reason: r.outcome.reason ?? null,
          verify_reasons: ev.verify?.performed ? ev.verify.reasons : null,
          duration_ms: ev.verify?.duration_ms ?? ev.duration_ms ?? null, offline: true,
          details: { lcd: r.outcome.lcd, device_result: ev.device_result ?? null, discrepancies: r.discrepancies, verification: r.outcome.verification ?? null, synced_at: ctx.now.toISOString() },
        },
        { onConflict: "event_id", ignoreDuplicates: true },
      );
      if (error) throw new Error(`log offline event: ${error.message}`);
      results.push({ event_id: ev.event_id, status: "processed", result: r.outcome.result, reason: r.outcome.reason, discrepancies: r.discrepancies });
    }
  }

  notifyLater(allAlerts);
  return { results, processed: fresh.length };
}
