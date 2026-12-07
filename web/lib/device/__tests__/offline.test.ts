/**
 * The device's offline mode (lib/device/offline.ts): decisions made from the cached /config,
 * queued in the batch format, and accepted unchanged by the server's replay.
 */
import { describe, expect, it } from "vitest";
import { replayOfflineBatch, type OfflineEvent } from "@/lib/attendance/engine";
import { DEFAULT_SETTINGS, type Deps } from "@/lib/attendance/types";
import { kigaliToUtc } from "@/lib/time";
import type { DeviceConfig, QueuedEvent } from "../contract";
import { offlineAction, offlineScan, offlineVerify, personByCard, personBySlot, reviveWorld, serializeWorld, slotsFor, worldFromConfig } from "../offline";
import { offlineEventSchema } from "../schemas";

const MON = "2026-11-16";
const k = (t: string, date = MON) => kigaliToUtc(date, t);

const cfg: DeviceConfig = {
  device: { id: "dev-b", name: "Room B Device", room: "Room B", fp_capacity: 162 },
  roster_version: 1,
  settings: { ...DEFAULT_SETTINGS },
  course_settings: { "101": { ...DEFAULT_SETTINGS }, "102": { ...DEFAULT_SETTINGS } },
  today: [],
  timetable: [
    { slot_id: "s101", weekday: 1, start_local: "08:00", end_local: "13:00", valid_from: "2026-11-01", valid_to: "2027-03-31", course_code: "101", course_name: "English", instructor_id: "eric" },
    { slot_id: "s102", weekday: 2, start_local: "08:00", end_local: "11:00", valid_from: "2026-11-01", valid_to: "2027-03-31", course_code: "102", course_name: "Mathematics", instructor_id: "eric" },
  ],
  roster: [
    { person_id: "grace", name_short: "Grace U.", name_lcd: "Grace UWIMANA", role: "admin", card_uid: "7C3E0B52", fp_slot: 1, course_codes: [] },
    { person_id: "eric", name_short: "Eric H.", name_lcd: "Eric HABIMANA", role: "instructor", card_uid: "4F2A9C11", fp_slot: 2, course_codes: ["101", "102"] },
    { person_id: "jean", name_short: "Jean M.", name_lcd: "Jean MUGISHA", role: "student", card_uid: "A1B2C3D4", fp_slot: 3, course_codes: ["101", "102"] },
    { person_id: "aline", name_short: "Aline U.", name_lcd: "Aline UWASE", role: "student", card_uid: "B2C3D4E5", fp_slot: 4, course_codes: ["101"] },
    { person_id: "paul", name_short: "Paul N.", name_lcd: "Paul NDAYISABA", role: "student", card_uid: "D4E5F607", fp_slot: 5, course_codes: [] },
  ],
  flagged_cards: [],
  experiment: null,
  server_time: k("07:00").toISOString(),
};

function scripted(draws: number[] = []): Deps {
  let n = 0;
  const queue = [...draws];
  return { randomInt: () => queue.shift() ?? 99, newId: () => `id-${++n}` };
}

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

/** Runs a short offline class and returns the queue. */
function offlineClass() {
  const deps = scripted();
  const queue: QueuedEvent[] = [];
  let w = worldFromConfig(cfg, k("07:50"));
  const push = (e?: QueuedEvent) => e && queue.push(e);
  const outcomes: string[] = [];

  let s = offlineScan(w, cfg, { eventId: uuid(1), at: k("07:58"), credential: { type: "fingerprint", value: "2" } }, deps);
  w = s.world; push(s.event); outcomes.push(s.outcome.result);

  s = offlineScan(w, cfg, { eventId: uuid(2), at: k("08:03"), credential: { type: "card", value: "A1B2C3D4" }, forceVerify: true, durationMs: 200 }, deps);
  w = s.world; outcomes.push(s.outcome.result);
  const v = offlineVerify(w, cfg, s.pending!, { at: new Date(k("08:03").getTime() + 4000), slot: 3 });
  w = v.world; push(v.event); outcomes.push(v.outcome.result);

  s = offlineScan(w, cfg, { eventId: uuid(3), at: k("08:05"), credential: { type: "card", value: "B2C3D4E5" } }, deps);
  w = s.world; push(s.event); outcomes.push(s.outcome.result);

  s = offlineScan(w, cfg, { eventId: uuid(4), at: k("08:06"), credential: { type: "card", value: "DEADBEEF" } }, deps);
  w = s.world; push(s.event); outcomes.push(s.outcome.result);

  // Jean's card at check-out, but Aline's finger: a borrowed card
  s = offlineScan(w, cfg, { eventId: uuid(5), at: k("13:01"), credential: { type: "card", value: "A1B2C3D4" }, forceVerify: true }, deps);
  w = s.world; outcomes.push(s.outcome.result);
  const p = offlineVerify(w, cfg, s.pending!, { at: new Date(k("13:01").getTime() + 6000), slot: 4 });
  w = p.world; push(p.event); outcomes.push(p.outcome.result);

  const c = offlineAction(w, cfg, { eventId: uuid(6), at: k("13:05"), slot: 2, action: "close" });
  w = c.world; push(c.event); outcomes.push(c.outcome.result);
  return { queue, outcomes, world: w };
}

describe("offline device", () => {
  it("builds today's slots from the weekly timetable, for the device's own date", () => {
    expect(slotsFor(cfg, k("09:00")).map((s) => s.courseCode)).toEqual(["101"]);
    expect(slotsFor(cfg, k("09:00", "2026-11-17")).map((s) => s.courseCode)).toEqual(["102"]);
    expect(slotsFor(cfg, k("09:00", "2027-04-05"))).toEqual([]); // after valid_to
    expect(slotsFor(cfg, k("09:00"))[0].start.toISOString()).toBe("2026-11-16T06:00:00.000Z");
  });

  it("resolves cards and fingerprint slots from the roster", () => {
    expect(personByCard(cfg, "a1b2c3d4")?.id).toBe("jean");
    expect(personBySlot(cfg, 2)?.role).toBe("instructor");
    expect(personBySlot(cfg, 99)).toBeNull();
  });

  it("runs a class with the same rules and queues every decision", () => {
    const { queue, outcomes } = offlineClass();
    expect(outcomes).toEqual([
      "SESSION_OPENED", "VERIFY_REQUIRED", "VERIFIED", "CHECKED_IN", "UNKNOWN_CREDENTIAL",
      "VERIFY_REQUIRED", "SUSPECTED_PROXY", "SESSION_CLOSED",
    ]);
    expect(queue.map((e) => e.device_result)).toEqual(["SESSION_OPENED", "VERIFIED", "CHECKED_IN", "UNKNOWN_CREDENTIAL", "SUSPECTED_PROXY", "SESSION_CLOSED"]);
    expect(queue[1].verify).toEqual({ performed: true, reasons: ["forced"], fingerprint_slot: 3, duration_ms: 4000 });
    expect(queue[4].verify).toMatchObject({ performed: true, fingerprint_slot: 4, duration_ms: 6000 });
    expect(queue[5]).toMatchObject({ kind: "instructor_action", action: "close", credential: { type: "fingerprint", value: "2" } });
  });

  it("every queued event passes the server's batch validation", () => {
    for (const e of offlineClass().queue) expect(offlineEventSchema.safeParse(e).success, e.event_id).toBe(true);
  });

  it("no finger within the time limit → SUSPECTED_PROXY with reason timeout", () => {
    let w = worldFromConfig(cfg, k("07:50"));
    w = offlineScan(w, cfg, { eventId: uuid(1), at: k("07:58"), credential: { type: "fingerprint", value: "2" } }, scripted()).world;
    const s = offlineScan(w, cfg, { eventId: uuid(2), at: k("08:02"), credential: { type: "card", value: "A1B2C3D4" } }, scripted([0])); // random hit
    expect(s.outcome.result).toBe("VERIFY_REQUIRED");
    expect(s.pending!.reasons).toEqual(["random"]);
    const v = offlineVerify(s.world, cfg, s.pending!, { at: new Date(k("08:02").getTime() + 10_000), slot: null });
    expect(v.outcome.result).toBe("SUSPECTED_PROXY");
    expect(v.event!.verify).toMatchObject({ fingerprint_slot: null, reason: "timeout", reasons: ["random"] });
  });

  it("flagged cards from the config are always verified", () => {
    const flagged = { ...cfg, flagged_cards: [{ card_uid: "B2C3D4E5", remaining_sessions: 2 }] };
    let w = worldFromConfig(flagged, k("07:50"));
    w = offlineScan(w, flagged, { eventId: uuid(1), at: k("07:58"), credential: { type: "fingerprint", value: "2" } }, scripted()).world;
    const s = offlineScan(w, flagged, { eventId: uuid(2), at: k("08:04"), credential: { type: "card", value: "B2C3D4E5" } }, scripted());
    expect(s.pending?.reasons).toEqual(["flagged_card"]);
  });

  it("a session the device saw open before going offline is still open", () => {
    const open: DeviceConfig = {
      ...cfg,
      today: [{
        slot_id: "s101", course_code: "101", course_name: "English", instructor_id: "eric",
        start: k("08:00").toISOString(), end: k("13:00").toISOString(), start_local: "08:00", end_local: "13:00",
        session: { id: "sess-1", status: "open", opened_at: k("07:57").toISOString(), checkout_from: k("13:00").toISOString(), high_security: false, closed_at: null },
      }],
    };
    const s = offlineScan(worldFromConfig(open, k("08:01")), open, { eventId: uuid(1), at: k("08:01"), credential: { type: "card", value: "B2C3D4E5" } }, scripted());
    expect(s.outcome).toMatchObject({ result: "CHECKED_IN", sessionId: "sess-1" });
  });

  it("the course-code prompt is not queued; the follow-up scan is", () => {
    const two: DeviceConfig = {
      ...cfg,
      timetable: [...cfg.timetable, { slot_id: "s102b", weekday: 1, start_local: "08:00", end_local: "10:00", valid_from: null, valid_to: null, course_code: "102", course_name: "Mathematics", instructor_id: "eric" }],
    };
    const w = worldFromConfig(two, k("07:55"));
    const ask = offlineScan(w, two, { eventId: uuid(1), at: k("07:55"), credential: { type: "fingerprint", value: "2" } }, scripted());
    expect(ask.outcome.result).toBe("NEED_COURSE_CODE");
    expect(ask.event).toBeUndefined();
    const go = offlineScan(ask.world, two, { eventId: uuid(2), at: k("07:55"), credential: { type: "fingerprint", value: "2" }, keypadInput: "102" }, scripted());
    expect(go.outcome.lcd[0]).toBe("MATHEMATICS 102");
    expect(go.event).toMatchObject({ keypad_input: "102", device_result: "SESSION_OPENED" });
  });

  it("the server's replay of the queue reaches the same results, without discrepancies", () => {
    const { queue } = offlineClass();
    const server = worldFromConfig(cfg, k("07:00")); // server rebuilds from its own data; here the same roster
    const events: OfflineEvent[] = queue.map((e) => ({
      eventId: e.event_id,
      kind: e.kind,
      deviceTime: new Date(e.device_time),
      credential: e.credential,
      person: e.credential.type === "card" ? personByCard(cfg, e.credential.value) : personBySlot(cfg, Number(e.credential.value)),
      keypadInput: e.keypad_input,
      action: e.action,
      value: e.value,
      deviceResult: e.device_result,
      deviceVerify: e.verify && {
        performed: e.verify.performed,
        reasons: e.verify.reasons,
        matchedProfileId: e.verify.fingerprint_slot == null ? null : personBySlot(cfg, e.verify.fingerprint_slot)?.id ?? null,
        reason: e.verify.reason,
        durationMs: e.verify.duration_ms,
      },
    }));
    const people = (id: string) => cfg.roster.map((r) => personByCard(cfg, r.card_uid!)).find((p) => p?.id === id) ?? null;
    const { results } = replayOfflineBatch(server, [...events].reverse(), { newId: () => crypto.randomUUID() }, people);
    expect(results.map((r) => r.outcome.result)).toEqual(queue.map((e) => e.device_result));
    expect(results.flatMap((r) => r.discrepancies)).toEqual([]);
  });

  it("the offline world survives a save / load (SD card or localStorage)", () => {
    const { world } = offlineClass();
    const back = reviveWorld(serializeWorld(world));
    expect(back).toEqual(world);
    expect(back.sessions[0].openedAt).toBeInstanceOf(Date);
  });
});
