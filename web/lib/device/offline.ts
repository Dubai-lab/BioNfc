/**
 * The device's offline mode (CLAUDE.md 7.6), written against the same rules engine the server uses.
 *
 * The device only has its cached GET /config: roster, weekly timetable, settings, flagged cards and
 * the sessions it knew about. From that we build an engine World, run the engine locally, and turn
 * every decision into a QueuedEvent for POST /events/batch, where the server re-checks it.
 *
 * Used by the web simulator (in the browser) and by the unit tests. The ESP32 firmware implements
 * the same logic in C++ (firmware/src/offline.cpp).
 */
import { applyEffects, processInstructorAction, processScan, processVerification } from "@/lib/attendance/engine";
import type { Deps, Outcome, Person, Session, Slot, World } from "@/lib/attendance/types";
import { kigaliDate, kigaliToUtc, kigaliWeekday } from "@/lib/time";
import type { DeviceConfig, QueuedEvent, RosterEntry } from "./contract";

/** Randomness like esp_random(): unpredictable, not time-based. Works in the browser and in Node. */
export const deviceDeps: Deps = {
  randomInt: (max) => {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x1_0000_0000 / max) * max; // reject the biased tail
    do globalThis.crypto.getRandomValues(buf);
    while (buf[0] >= limit);
    return buf[0] % max;
  },
  newId: () => globalThis.crypto.randomUUID(),
};

const toPerson = (r: RosterEntry): Person => ({ id: r.person_id, role: r.role, fullName: r.name_lcd, active: true, cardUid: r.card_uid });

export const personByCard = (cfg: DeviceConfig, uid: string) => {
  const r = cfg.roster.find((p) => p.card_uid === uid.toUpperCase());
  return r ? toPerson(r) : null;
};
export const personBySlot = (cfg: DeviceConfig, slot: number) => {
  const r = cfg.roster.find((p) => p.fp_slot === slot);
  return r ? toPerson(r) : null;
};
const personById = (cfg: DeviceConfig) => (id: string) => {
  const r = cfg.roster.find((p) => p.person_id === id);
  return r ? toPerson(r) : null;
};

/** The timetable slots of this room on the Kigali date of `at` (course code is used as the course id offline). */
export function slotsFor(cfg: DeviceConfig, at: Date): Slot[] {
  const date = kigaliDate(at);
  const weekday = kigaliWeekday(at);
  return cfg.timetable
    .filter((t) => t.weekday === weekday && (!t.valid_from || t.valid_from <= date) && (!t.valid_to || t.valid_to >= date))
    .map((t) => ({
      id: t.slot_id,
      courseId: t.course_code,
      courseCode: t.course_code,
      courseName: t.course_name,
      instructorId: t.instructor_id,
      start: kigaliToUtc(date, t.start_local),
      end: kigaliToUtc(date, t.end_local),
    }));
}

/** Builds the device's own picture of the world from the cached config. */
export function worldFromConfig(cfg: DeviceConfig, at: Date): World {
  const sessions: Session[] = cfg.today
    .filter((t) => t.session)
    .map((t) => {
      const s = t.session!;
      return {
        id: s.id,
        slotId: t.slot_id,
        courseId: t.course_code,
        courseCode: t.course_code,
        courseName: t.course_name,
        instructorId: t.instructor_id,
        scheduledStart: new Date(t.start),
        scheduledEnd: new Date(t.end),
        openedAt: new Date(s.opened_at),
        openedBy: t.instructor_id,
        checkoutFrom: new Date(s.checkout_from),
        highSecurity: s.high_security,
        closedAt: s.closed_at ? new Date(s.closed_at) : null,
        closedBy: s.closed_at ? "instructor" : null,
        flags: {},
      };
    });
  return {
    deviceId: cfg.device.id,
    settings: cfg.settings,
    courseSettings: cfg.course_settings,
    slots: slotsFor(cfg, at),
    sessions,
    attendance: [],
    enrollments: cfg.roster
      .filter((p) => p.role === "student")
      .flatMap((p) => p.course_codes.map((code) => ({ courseId: code, studentId: p.person_id }))),
    recentCardTaps: [],
    cardFlags: cfg.flagged_cards.flatMap((f) => {
      const owner = cfg.roster.find((p) => p.card_uid === f.card_uid);
      return owner ? [{ cardUid: f.card_uid, studentId: owner.person_id, remainingSessions: f.remaining_sessions }] : [];
    }),
    pending: [],
  };
}

/** Keeps the slots in step with the device clock (the device may stay offline past midnight). */
const withSlots = (world: World, cfg: DeviceConfig, at: Date): World => ({ ...world, slots: slotsFor(cfg, at) });

/** A card tap that needs a finger: kept until /verify-equivalent input arrives. */
export interface OfflinePending {
  token: string;
  event: Omit<QueuedEvent, "device_result" | "verify">;
  reasons: NonNullable<QueuedEvent["verify"]>["reasons"];
  promptedAt: Date;
}

export interface OfflineStep {
  world: World;
  outcome: Outcome;
  /** Ready to append to the queue (absent while a fingerprint is still awaited). */
  event?: QueuedEvent;
  pending?: OfflinePending;
}

export function offlineScan(
  world: World,
  cfg: DeviceConfig,
  input: { eventId: string; at: Date; credential: { type: "card" | "fingerprint"; value: string }; keypadInput?: string; forceVerify?: boolean; durationMs?: number },
  deps: Deps = deviceDeps,
): OfflineStep {
  const w0 = withSlots(world, cfg, input.at);
  const person = input.credential.type === "card" ? personByCard(cfg, input.credential.value) : personBySlot(cfg, Number(input.credential.value));
  const outcome = processScan(
    w0,
    {
      at: input.at,
      credential: input.credential,
      person,
      keypadInput: input.keypadInput,
      forceVerify: input.forceVerify,
      verifyRateOverride: cfg.experiment?.verify_rate_pct,
    },
    deps,
  );
  const w1 = applyEffects(w0, outcome.effects);
  const base = {
    event_id: input.eventId,
    kind: "scan" as const,
    device_time: input.at.toISOString(),
    credential: input.credential,
    ...(input.keypadInput ? { keypad_input: input.keypadInput } : {}),
    ...(input.durationMs !== undefined ? { duration_ms: input.durationMs } : {}),
  };
  if (outcome.result === "VERIFY_REQUIRED" && outcome.verify) {
    const reasons = outcome.verify.reasons.filter((r): r is OfflinePending["reasons"][number] => r !== "offline_device");
    return { world: w1, outcome, pending: { token: outcome.verify.token, event: base, reasons, promptedAt: input.at } };
  }
  // NEED_COURSE_CODE is only a prompt: the follow-up scan with keypad_input is the real event.
  if (outcome.result === "NEED_COURSE_CODE") return { world: w1, outcome };
  return { world: w1, outcome, event: { ...base, device_result: outcome.result } };
}

/** The finger placed after an offline VERIFY_REQUIRED: compare its slot with the card owner's (from the roster). */
export function offlineVerify(
  world: World,
  cfg: DeviceConfig,
  pending: OfflinePending,
  input: { at: Date; slot: number | null; reason?: "timeout" | "no_match" | "sensor_error" },
): OfflineStep {
  const matched = input.slot === null ? null : personBySlot(cfg, input.slot);
  const reason = input.slot === null ? (input.reason ?? "timeout") : matched ? undefined : "no_match";
  const outcome = processVerification(world, pending.token, { matchedProfileId: matched?.id ?? null, reason }, input.at, personById(cfg));
  const durationMs = Math.max(0, input.at.getTime() - pending.promptedAt.getTime());
  return {
    world: applyEffects(world, outcome.effects),
    outcome,
    event: {
      ...pending.event,
      device_result: outcome.result,
      verify: { performed: true, reasons: pending.reasons, fingerprint_slot: input.slot, ...(reason ? { reason } : {}), duration_ms: durationMs },
    },
  };
}

export function offlineAction(
  world: World,
  cfg: DeviceConfig,
  input: { eventId: string; at: Date; slot: number; action: "set_checkout" | "high_security" | "close"; value?: string },
): OfflineStep {
  const w0 = withSlots(world, cfg, input.at);
  const outcome = processInstructorAction(w0, { at: input.at, person: personBySlot(cfg, input.slot), action: input.action, value: input.value });
  return {
    world: applyEffects(w0, outcome.effects),
    outcome,
    event: {
      event_id: input.eventId,
      kind: "instructor_action",
      device_time: input.at.toISOString(),
      credential: { type: "fingerprint", value: String(input.slot) },
      action: input.action,
      ...(input.value ? { value: input.value } : {}),
      device_result: outcome.result,
    },
  };
}

// --- storage (the simulator keeps this in localStorage, the ESP32 on the SD card) ---------------

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
export const serializeWorld = (w: World) => JSON.stringify(w);
export const reviveWorld = (s: string): World => JSON.parse(s, (_k, v) => (typeof v === "string" && ISO.test(v) ? new Date(v) : v));
