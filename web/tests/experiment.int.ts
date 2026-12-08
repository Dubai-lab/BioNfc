/**
 * Experiment mode (section 10) end to end: a run is active, a borrowed-card tap is planned,
 * the device API tags the scans, and the sync turns them into attempts with the right outcome
 * and timing. Runs against the dev server on Monday 11 Jan 2027 and removes what it created.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { kigaliToUtc } from "@/lib/time";
import { syncRun } from "@/lib/experiments/sync";
import { getRunData, experimentReport } from "@/lib/experiments/data";

config({ path: ".env.local", quiet: true });
const BASE = process.env.API_BASE ?? "http://localhost:3000";
const KEY = process.env.SIM_DEVICE_KEY!;
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

const DAY = "2027-01-11"; // Monday: 101 English 08:00–13:00, Room B
const at = (t: string) => kigaliToUtc(DAY, t).toISOString();
const JEAN_CARD = "A1B2C3D4";
const SLOT = { admin: 1, eric: 2, jean: 3 };
const startedAt = new Date().toISOString();
const eventIds: string[] = [];
let runId = "";
let jeanId = "";
let adminId = "";

async function post(path: string, clock: string, body: Record<string, unknown>, force = false) {
  const event_id = randomUUID();
  eventIds.push(event_id);
  const r = await fetch(`${BASE}/api/device${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Device-Key": KEY, "X-Test-Clock": clock, ...(force ? { "X-Force-Verify": "1" } : {}) },
    body: JSON.stringify({ event_id, ...body }),
  });
  expect(r.status).toBe(200);
  return r.json();
}
const scan = (clock: string, credential: { type: "card" | "fingerprint"; value: string }, durationMs: number, force = false) =>
  post("/scan", clock, { credential, device_time: clock, duration_ms: durationMs }, force);
const verify = (clock: string, token: string, slot: number | null, durationMs: number) =>
  post("/verify", clock, { verify_token: token, fingerprint_slot: slot, duration_ms: durationMs, ...(slot === null ? { reason: "timeout" } : {}) });

async function cleanup() {
  if (runId) await db.from("experiment_runs").delete().eq("id", runId); // attempts cascade
  const { data } = await db.from("class_sessions").select("id").eq("session_date", DAY);
  const ids = (data ?? []).map((s) => s.id);
  if (ids.length) {
    await db.from("scan_events").delete().in("session_id", ids);
    await db.from("class_sessions").delete().in("id", ids); // attendance, pending, alerts cascade
  }
  if (eventIds.length) await db.from("scan_events").delete().in("event_id", eventIds);
  await db.from("card_flags").delete().gte("created_at", startedAt);
}

beforeAll(async () => {
  expect(KEY, "SIM_DEVICE_KEY missing: run npm run seed").toBeTruthy();
  const { data: active } = await db.from("experiment_runs").select("name").eq("status", "active").maybeSingle();
  expect(active, `End the running experiment "${active?.name}" before this test`).toBeNull();
  const { data } = await db.from("profiles").select("id, role").in("role", ["student", "admin"]);
  jeanId = data!.find((p) => p.role === "student")!.id;
  adminId = data!.find((p) => p.role === "admin")!.id;
  await cleanup();
  await db.from("card_flags").update({ remaining_sessions: 0 }).eq("card_uid", JEAN_CARD);
  // 0% random rate: only the forced check and the flagged card ask for a finger, so the test is deterministic
  const { data: run, error } = await db.from("experiment_runs").insert({ name: "Integration test run", verify_rate_pct: 0, status: "active", created_by: adminId }).select("id").single();
  expect(error).toBeNull();
  runId = run!.id;
});

afterAll(cleanup);

describe("experiment run", () => {
  it("the device config announces the experiment", async () => {
    const r = await fetch(`${BASE}/api/device/config`, { headers: { "X-Device-Key": KEY, "X-Test-Clock": at("07:50") } });
    expect((await r.json()).experiment).toEqual({ id: runId, name: "Integration test run", verify_rate_pct: 0 });
  });

  it("a planned borrowed-card tap is detected by the wrong finger", async () => {
    expect((await scan(at("07:58"), { type: "fingerprint", value: String(SLOT.eric) }, 1200)).result).toBe("SESSION_OPENED");
    await db.from("experiment_attempts").insert({ run_id: runId, card_uid: JEAN_CARD, card_owner_id: jeanId, actual_person_id: adminId, is_shared: true, note: "test" });

    const tap = await scan(at("08:02"), { type: "card", value: JEAN_CARD }, 300, true);
    expect(tap.result).toBe("VERIFY_REQUIRED");
    // before the finger: the attempt waits
    await syncRun(db, runId);
    const { data: waiting } = await db.from("experiment_attempts").select("is_shared, method, verification, detected").eq("run_id", runId);
    expect(waiting).toEqual([{ is_shared: true, method: "card_fingerprint", verification: null, detected: null }]);

    expect((await verify(at("08:02"), tap.verify_token, SLOT.admin, 2500)).result).toBe("SUSPECTED_PROXY");
    expect(await syncRun(db, runId)).toEqual({ inserted: 0, filled: 0, updated: 1 });
    const { data: rows } = await db.from("experiment_attempts").select("is_shared, method, verification, detected, duration_ms, scan_event_id").eq("run_id", runId);
    expect(rows).toEqual([expect.objectContaining({ is_shared: true, method: "card_fingerprint", verification: "failed", detected: true, duration_ms: 2800 })]);
    expect(rows![0].scan_event_id).toBeTruthy();
  });

  it("the owner's own check-out (flagged card, finger asked) is a genuine verified attempt", async () => {
    await post("/instructor/action", at("09:00"), { fingerprint_slot: SLOT.eric, action: "set_checkout", value: "0900" });
    const tap = await scan(at("09:05"), { type: "card", value: JEAN_CARD }, 250);
    expect(tap.result).toBe("VERIFY_REQUIRED"); // flagged after the suspected proxy
    expect((await verify(at("09:05"), tap.verify_token, SLOT.jean, 3100)).result).toBe("VERIFIED");
    // a refused scan is not an attempt
    expect((await scan(at("09:06"), { type: "card", value: JEAN_CARD }, 250)).result).not.toMatch(/CHECKED|VERIFY/);
    expect(await syncRun(db, runId)).toEqual({ inserted: 1, filled: 0, updated: 0 });
    expect(await syncRun(db, runId)).toEqual({ inserted: 0, filled: 0, updated: 0 }); // idempotent
  });

  it("results: detection, false alarms, timing and the report", async () => {
    const data = (await getRunData(db, runId))!;
    const r = data.results;
    expect(r.shared).toMatchObject({ attempts: 1, detected: 1, rate: 1 });
    expect(r.genuine).toMatchObject({ cardAttempts: 1, verified: 1, falseAlarms: 0 });
    const t = Object.fromEntries(r.timing.map((x) => [x.method, x]));
    expect(t.card_fingerprint).toMatchObject({ attempts: 2, avgSeconds: (2800 + 3350) / 2 / 1000 });
    expect(data.attempts.find((a) => a.isShared)).toMatchObject({ ownerName: expect.any(String), actualName: expect.any(String) });
    const report = experimentReport(data);
    expect(report.tables.map((x) => x.title)).toEqual(["Detection probability by number of shares", "Shared cards", "Time per student", "Attempts"]);
    expect(report.chart!.series).toHaveLength(2);
  });

  it("scans after the run ends are not tagged", async () => {
    await db.from("experiment_runs").update({ status: "completed", ended_at: new Date().toISOString() }).eq("id", runId);
    const r = await scan(at("09:10"), { type: "fingerprint", value: String(SLOT.eric) }, 1200); // closes the class
    expect(r.result).toBe("SESSION_CLOSED");
    const { data } = await db.from("scan_events").select("experiment_run_id").eq("event_id", eventIds[eventIds.length - 1]).single();
    expect(data!.experiment_run_id).toBeNull();
  });
});
