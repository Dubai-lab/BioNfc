/**
 * End-to-end tests of /api/device/* against the running app (npm run dev) and the real database.
 * Uses the seeded "Room B Device" (SIM_DEVICE_KEY) and the dev-only X-Test-Clock header on
 * Monday 4 / Tuesday 5 Jan 2027, then removes everything it created.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { kigaliToUtc } from "@/lib/time";

config({ path: ".env.local", quiet: true });
const BASE = process.env.API_BASE ?? "http://localhost:3000";
const KEY = process.env.SIM_DEVICE_KEY!;
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

const MON = "2027-01-04";
const TUE = "2027-01-05";
const at = (time: string, date = MON) => kigaliToUtc(date, time).toISOString();

const JEAN_CARD = "A1B2C3D4";
const SLOT = { admin: 1, eric: 2, jean: 3 };
const eventIds: string[] = [];
const commandIds: string[] = [];
const timings: number[] = [];
const startedAt = new Date().toISOString();

async function call(method: "GET" | "POST", path: string, opts: { body?: unknown; clock?: string; key?: string | null; force?: boolean } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.key !== null) headers["X-Device-Key"] = opts.key ?? KEY;
  if (opts.clock) headers["X-Test-Clock"] = opts.clock;
  if (opts.force) headers["X-Force-Verify"] = "1";
  const t0 = performance.now();
  const res = await fetch(`${BASE}${path}`, { method, headers, body: opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body) });
  timings.push(performance.now() - t0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- responses differ per endpoint; the assertions check them
  const json = (await res.json()) as Record<string, any>;
  // optional request/response transcript for docs/DEVICE_API.md (the device key is never written)
  if (process.env.API_TRANSCRIPT) {
    appendFileSync(process.env.API_TRANSCRIPT, JSON.stringify({ method, path, clock: opts.clock, force: opts.force, body: opts.body, status: res.status, json }) + "\n");
  }
  return { status: res.status, json };
}

const ev = () => {
  const id = randomUUID();
  eventIds.push(id);
  return id;
};
const scan = (clock: string, credential: { type: "card" | "fingerprint"; value: string }, extra: Record<string, unknown> = {}, force = false) =>
  call("POST", "/api/device/scan", { clock, force, body: { event_id: ev(), credential, device_time: clock, ...extra } });

let jeanId = "";
let adminId = "";

async function cleanup() {
  const { data: sessions } = await db.from("class_sessions").select("id").in("session_date", [MON, TUE]);
  const ids = (sessions ?? []).map((s) => s.id);
  if (ids.length) {
    await db.from("scan_events").delete().in("session_id", ids);
    await db.from("audit_log").delete().in("entity_id", ids);
    await db.from("class_sessions").delete().in("id", ids);
  }
  if (eventIds.length) await db.from("scan_events").delete().in("event_id", eventIds);
  await db.from("card_flags").delete().gte("created_at", startedAt);
  await db.from("card_flags").update({ remaining_sessions: 0 }).eq("card_uid", JEAN_CARD); // seed flag consumed by tests
  if (commandIds.length) await db.from("device_commands").delete().in("id", commandIds);
}

beforeAll(async () => {
  expect(KEY, "SIM_DEVICE_KEY missing — run npm run seed").toBeTruthy();
  const r = await fetch(BASE).catch(() => null);
  expect(r?.ok, `Dev server not running at ${BASE} (npm run dev)`).toBe(true);
  const { data } = await db.from("profiles").select("id, role").in("role", ["student", "admin"]);
  jeanId = data!.find((p) => p.role === "student")!.id;
  adminId = data!.find((p) => p.role === "admin")!.id;
  await cleanup();
  // the seeded history may leave Jean's card flagged; start clean so results are predictable
  await db.from("card_flags").update({ remaining_sessions: 0 }).eq("card_uid", JEAN_CARD);
});

afterAll(async () => {
  await cleanup();
  const sorted = [...timings].sort((a, b) => a - b);
  console.log(`\n${timings.length} requests · median ${Math.round(sorted[Math.floor(sorted.length / 2)])} ms · p90 ${Math.round(sorted[Math.floor(sorted.length * 0.9)])} ms`);
});

describe("authentication and errors", () => {
  it("rejects a missing or wrong device key with {error, code}", async () => {
    expect((await call("GET", "/api/device/config", { key: null })).json).toMatchObject({ code: "missing_device_key" });
    const bad = await call("GET", "/api/device/config", { key: "bfd_nope" });
    expect(bad.status).toBe(401);
    expect(bad.json).toMatchObject({ code: "invalid_device_key", error: expect.any(String), server_time: expect.any(String) });
  });

  it("validates bodies with zod", async () => {
    const r = await call("POST", "/api/device/scan", { body: { event_id: "not-a-uuid", credential: { type: "card", value: "zz" } } });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe("invalid_request");
    expect((await call("POST", "/api/device/scan", { body: "{not json" })).json.code).toBe("invalid_json");
  });
});

describe("config and heartbeat", () => {
  it("returns roster, settings, today's classes and server time (honouring the test clock)", async () => {
    const r = await call("GET", "/api/device/config", { clock: at("07:30") });
    expect(r.status).toBe(200);
    expect(r.json.server_time).toBe(at("07:30"));
    expect(r.json.device).toMatchObject({ name: "Room B Device", room: "Room B", fp_capacity: 162 });
    expect(r.json.settings).toMatchObject({ verify_rate_pct: 20, verify_timeout_s: 10 });
    expect(r.json.today).toEqual([expect.objectContaining({ course_code: "101", start_local: "08:00", end_local: "13:00", session: null })]);
    const jean = r.json.roster.find((p: { role: string }) => p.role === "student");
    expect(jean).toMatchObject({ name_short: "Jean M.", card_uid: JEAN_CARD, fp_slot: SLOT.jean, course_codes: ["101", "102", "201", "202"] });
    expect(r.json.roster.map((p: { role: string }) => p.role).sort()).toEqual(["admin", "instructor", "student"]);
    expect(r.json.timetable.length).toBeGreaterThanOrEqual(6);
  });

  it("stores the heartbeat", async () => {
    const r = await call("POST", "/api/device/heartbeat", { body: { firmware: "sim-0.1", wifi_rssi: -61, sd_free_mb: 3800, stored_templates: 3, queue_length: 0, uptime_s: 120 } });
    expect(r.json).toMatchObject({ ok: true, pending_commands: expect.any(Number) });
    const { data } = await db.from("devices").select("firmware, wifi_rssi, last_seen_at").eq("name", "Room B Device").single();
    expect(data).toMatchObject({ firmware: "sim-0.1", wifi_rssi: -61 });
  });
});

describe("a full class, online", () => {
  let sessionId = "";

  it("student before the class is open → Class not open", async () => {
    const r = await scan(at("07:55"), { type: "card", value: JEAN_CARD });
    expect(r.json).toMatchObject({ result: "REJECTED", reason: "class_not_open", led: "red", beep: 2 });
    expect(r.json.lcd).toHaveLength(4);
  });

  it("instructor card is refused, fingerprint opens the class", async () => {
    expect((await scan(at("07:57"), { type: "card", value: "4F2A9C11" })).json.reason).toBe("instructor_needs_fingerprint");
    const r = await scan(at("07:58"), { type: "fingerprint", value: String(SLOT.eric) });
    expect(r.json).toMatchObject({ result: "SESSION_OPENED", lcd: ["ENGLISH 101", "CLASS OPEN", "Opened 07:58", "Students may tap"] });
    sessionId = r.json.session_id;
    const { data } = await db.from("class_sessions").select("status, opened_at, session_date").eq("id", sessionId).single();
    expect(data).toMatchObject({ status: "open", session_date: MON });
  });

  it("card tap → VERIFY_REQUIRED (forced) → right finger → VERIFIED; retries are idempotent", async () => {
    const id = ev();
    const body = { event_id: id, credential: { type: "card", value: JEAN_CARD }, device_time: at("08:03") };
    const first = await call("POST", "/api/device/scan", { clock: at("08:03"), force: true, body });
    expect(first.json).toMatchObject({ result: "VERIFY_REQUIRED", verify_timeout_s: 10, lcd: ["Verify identity", "Place finger:", "Jean M.", "10s"] });
    const retry = await call("POST", "/api/device/scan", { clock: at("08:03"), force: true, body });
    expect(retry.json).toMatchObject({ result: "VERIFY_REQUIRED", verify_token: first.json.verify_token, duplicate: true });

    const v = await call("POST", "/api/device/verify", { clock: at("08:03:06"), body: { event_id: ev(), verify_token: first.json.verify_token, fingerprint_slot: SLOT.jean, duration_ms: 4100 } });
    expect(v.json).toMatchObject({ result: "VERIFIED", led: "green", lcd: ["ENGLISH 101", "Jean MUGISHA", "Checked in 08:03", "On time, verified"] });
    const { data } = await db.from("attendance_records").select("check_in_status, check_in_verification, check_in_at").eq("session_id", sessionId).eq("student_id", jeanId).single();
    expect(data).toMatchObject({ check_in_status: "on_time", check_in_verification: "passed" });
    expect(new Date(data!.check_in_at).toISOString()).toBe(at("08:03"));
  });

  it("instructor sets check-out to 12:00 from the * menu; earlier taps are refused", async () => {
    const r = await call("POST", "/api/device/instructor/action", { clock: at("09:00"), body: { event_id: ev(), fingerprint_slot: SLOT.eric, action: "set_checkout", value: "1200" } });
    expect(r.json).toMatchObject({ result: "ACTION_DONE", lcd: ["ENGLISH 101", "Check-out time set", "12:00", ""] });
    expect((await scan(at("11:00"), { type: "card", value: JEAN_CARD })).json.reason).toBe("too_early_checkout");
  });

  it("someone else's finger at check-out → SUSPECTED_PROXY, alerts, card flagged", async () => {
    const tap = await scan(at("12:05"), { type: "card", value: JEAN_CARD }, {}, true);
    expect(tap.json.result).toBe("VERIFY_REQUIRED");
    const v = await call("POST", "/api/device/verify", { clock: at("12:05:05"), body: { event_id: ev(), verify_token: tap.json.verify_token, fingerprint_slot: SLOT.admin, duration_ms: 5000 } });
    expect(v.json).toMatchObject({ result: "SUSPECTED_PROXY", led: "red", beep: 2, lcd: ["Not verified", "Reported to", "instructor", ""] });

    const { data: rec } = await db.from("attendance_records").select("suspected_proxy, proxy_review, check_out_verification").eq("session_id", sessionId).eq("student_id", jeanId).single();
    expect(rec).toMatchObject({ suspected_proxy: true, proxy_review: "pending", check_out_verification: "failed" });
    const { data: alerts } = await db.from("alerts").select("type, recipient_id").eq("session_id", sessionId).eq("type", "suspected_proxy");
    expect(alerts).toHaveLength(2); // admin + instructor
    const { data: flag } = await db.from("card_flags").select("remaining_sessions").eq("card_uid", JEAN_CARD).gt("remaining_sessions", 0);
    expect(flag).toEqual([{ remaining_sessions: 3 }]);

    const { data: log } = await db.from("scan_events").select("kind, result, profile_id, verify_reasons").eq("session_id", sessionId).eq("result", "SUSPECTED_PROXY").single();
    expect(log).toMatchObject({ kind: "verify", profile_id: adminId, verify_reasons: expect.arrayContaining(["forced"]) });
  });

  it("unknown cards are logged too", async () => {
    const r = await scan(at("12:06"), { type: "card", value: "de:ad:be:ef" });
    expect(r.json).toMatchObject({ result: "UNKNOWN_CREDENTIAL", lcd: ["Unknown card", "DEADBEEF", "Ask the admin to", "register it"] });
    const { count } = await db.from("scan_events").select("id", { count: "exact", head: true }).eq("event_id", eventIds[eventIds.length - 1]).eq("result", "UNKNOWN_CREDENTIAL");
    expect(count).toBe(1);
  });

  it("instructor closes the class; final statuses are written", async () => {
    const r = await scan(at("12:10"), { type: "fingerprint", value: String(SLOT.eric) });
    expect(r.json).toMatchObject({ result: "SESSION_CLOSED", lcd: ["ENGLISH 101", "CLASS CLOSED", "Closed 12:10", "Taught 4h 12m"] });
    const { data: s } = await db.from("class_sessions").select("status, closed_by, flags").eq("id", sessionId).single();
    expect(s).toMatchObject({ status: "closed", closed_by: "instructor", flags: { teaching_pct: 84 } });
    const { data: rec } = await db.from("attendance_records").select("final_status").eq("session_id", sessionId).eq("student_id", jeanId).single();
    expect(rec!.final_status).toBe("suspected_proxy");
  });
});

describe("offline batch", () => {
  const offline = (time: string, credential: { type: "card" | "fingerprint"; value: string }, extra: Record<string, unknown> = {}) => ({
    event_id: ev(), kind: "scan", device_time: at(time, TUE), credential, ...extra,
  });

  it("replays a day in device-time order, re-checks it, and is idempotent", async () => {
    const events = [
      offline("11:06", { type: "fingerprint", value: String(SLOT.eric) }, { device_result: "SESSION_CLOSED" }),
      offline("08:20", { type: "card", value: JEAN_CARD }, { device_result: "VERIFIED", verify: { performed: true, reasons: ["flagged_card"], fingerprint_slot: SLOT.jean, duration_ms: 3800 } }),
      offline("07:58", { type: "fingerprint", value: String(SLOT.eric) }, { device_result: "SESSION_OPENED" }),
      offline("11:02", { type: "card", value: JEAN_CARD }, { device_result: "CHECKED_OUT" }),
      { event_id: "broken", device_time: "yesterday" },
    ];
    const r = await call("POST", "/api/device/events/batch", { clock: at("12:00", TUE), body: { events } });
    expect(r.status).toBe(200);
    const byId = Object.fromEntries(r.json.results.map((x: { event_id: string }) => [x.event_id, x]));
    expect(byId[events[2].event_id as string]).toMatchObject({ status: "processed", result: "SESSION_OPENED" });
    expect(byId[events[1].event_id as string]).toMatchObject({ status: "processed", result: "VERIFIED", discrepancies: [] });
    expect(byId[events[3].event_id as string]).toMatchObject({ status: "processed", result: "CHECKED_OUT" });
    expect(byId[events[0].event_id as string]).toMatchObject({ status: "processed", result: "SESSION_CLOSED" });
    expect(byId.broken).toMatchObject({ status: "invalid" });

    const { data: session } = await db.from("class_sessions").select("id, status, opened_at").eq("session_date", TUE).single();
    expect(session).toMatchObject({ status: "closed" });
    expect(new Date(session!.opened_at).toISOString()).toBe(at("07:58", TUE));
    const { data: rec } = await db.from("attendance_records").select("check_in_status, check_in_verification, final_status").eq("session_id", session!.id).eq("student_id", jeanId).single();
    expect(rec).toMatchObject({ check_in_status: "late", check_in_verification: "passed", final_status: "late" });
    const { data: logged } = await db.from("scan_events").select("offline").in("event_id", events.slice(0, 4).map((e) => e.event_id as string));
    expect(logged!.every((l) => l.offline)).toBe(true);

    const again = await call("POST", "/api/device/events/batch", { clock: at("12:00", TUE), body: { events: events.slice(0, 4) } });
    expect(again.json.results.every((x: { status: string }) => x.status === "duplicate")).toBe(true);
    expect(again.json.processed).toBe(0);
  });
});

describe("commands", () => {
  async function queue(type: string, payload: Record<string, unknown>, target: string) {
    const { data: device } = await db.from("devices").select("id").eq("name", "Room B Device").single();
    const { data, error } = await db.from("device_commands").insert({ device_id: device!.id, type, payload, target_profile_id: target, created_by: adminId }).select("id").single();
    if (error) throw error;
    commandIds.push(data.id);
    return data.id as string;
  }

  it("READ_CARD refuses a UID that belongs to someone else", async () => {
    const id = await queue("READ_CARD", { profile_id: adminId, display_name: "Grace U." }, adminId);
    const list = await call("GET", "/api/device/commands");
    expect(list.json.commands.map((c: { id: string }) => c.id)).toContain(id);
    expect((await call("GET", "/api/device/commands")).json.commands.map((c: { id: string }) => c.id)).not.toContain(id); // now "sent"

    const r = await call("POST", `/api/device/commands/${id}/result`, { body: { status: "done", data: { uid: JEAN_CARD } } });
    expect(r.json).toMatchObject({ ok: false, code: "card_taken", lcd: ["Card already used", JEAN_CARD, "Try another card", ""] });
    const { data } = await db.from("device_commands").select("status, error").eq("id", id).single();
    expect(data).toMatchObject({ status: "failed", error: expect.stringContaining("Jean Mugisha") });
  });

  it("ENROLL moves the person to the new slot; repeating the result is harmless", async () => {
    const id = await queue("ENROLL", { slot: 50, profile_id: adminId, display_name: "Grace U." }, adminId);
    await call("GET", "/api/device/commands");
    expect((await call("POST", `/api/device/commands/${id}/result`, { body: { status: "in_progress" } })).json.status).toBe("in_progress");
    const r = await call("POST", `/api/device/commands/${id}/result`, { body: { status: "done", data: { stored_templates: 3 } } });
    expect(r.json).toMatchObject({ ok: true, status: "done", lcd: ["Fingerprint saved", "Slot 50", "", ""] });
    const { data } = await db.from("fingerprints").select("slot").eq("profile_id", adminId);
    expect(data).toEqual([{ slot: 50 }]);
    expect((await call("POST", `/api/device/commands/${id}/result`, { body: { status: "done" } })).json).toMatchObject({ already: true });

    // put the admin back on slot 1
    const back = await queue("ENROLL", { slot: SLOT.admin, profile_id: adminId }, adminId);
    await call("POST", `/api/device/commands/${back}/result`, { body: { status: "done" } });
    expect((await db.from("fingerprints").select("slot").eq("profile_id", adminId)).data).toEqual([{ slot: SLOT.admin }]);
  });

  it("unknown command ids → 404", async () => {
    const r = await call("POST", `/api/device/commands/${randomUUID()}/result`, { body: { status: "done" } });
    expect(r.status).toBe(404);
    expect(r.json.code).toBe("command_not_found");
  });
});
