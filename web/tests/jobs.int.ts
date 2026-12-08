/**
 * Scheduled jobs (section 6.6) end to end: a class opened on a past Tuesday and never closed, with a
 * fingerprint check the reader never answered, is cleaned up by GET /api/cron/tick.
 * Runs against the dev server (npm run dev) and removes what it created (audit entries stay).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { kigaliToUtc } from "@/lib/time";

config({ path: ".env.local", quiet: true });
const BASE = process.env.API_BASE ?? "http://localhost:3000";
const KEY = process.env.SIM_DEVICE_KEY!;
const SECRET = process.env.CRON_SECRET!;
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

const DAY = "2026-11-17"; // a Tuesday before the seeded history: 102 Mathematics 08:00–11:00, Room B
const at = (t: string) => kigaliToUtc(DAY, t).toISOString();
const startedAt = new Date().toISOString();
const eventIds: string[] = [];

async function scan(clock: string, credential: { type: "card" | "fingerprint"; value: string }, force = false) {
  const event_id = randomUUID();
  eventIds.push(event_id);
  const r = await fetch(`${BASE}/api/device/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Device-Key": KEY, "X-Test-Clock": clock, ...(force ? { "X-Force-Verify": "1" } : {}) },
    body: JSON.stringify({ event_id, credential, device_time: clock }),
  });
  return r.json();
}
const tick = async () => {
  const r = await fetch(`${BASE}/api/cron/tick`, { headers: { authorization: `Bearer ${SECRET}` } });
  expect(r.status).toBe(200);
  return r.json();
};

async function cleanup() {
  const { data } = await db.from("class_sessions").select("id").eq("session_date", DAY);
  const ids = (data ?? []).map((s) => s.id);
  if (ids.length) {
    await db.from("scan_events").delete().in("session_id", ids);
    await db.from("class_sessions").delete().in("id", ids); // attendance, pending, alerts cascade
  }
  if (eventIds.length) await db.from("scan_events").delete().in("event_id", eventIds);
  await db.from("card_flags").delete().gte("created_at", startedAt);
}

let sessionId = "";

beforeAll(async () => {
  expect(KEY, "SIM_DEVICE_KEY missing").toBeTruthy();
  expect(SECRET, "CRON_SECRET missing from .env.local").toBeTruthy();
  await cleanup();
});
afterAll(cleanup);

describe("scheduled jobs", () => {
  it("refuses a call without the secret", async () => {
    const r = await fetch(`${BASE}/api/cron/tick`);
    expect(r.status).toBe(401);
  });

  it("auto-closes a forgotten class and times out an unanswered verification", async () => {
    const open = await scan(at("07:58"), { type: "fingerprint", value: "2" });
    expect(open.result).toBe("SESSION_OPENED");
    const tap = await scan(at("08:03"), { type: "card", value: "A1B2C3D4" }, true);
    expect(tap.result).toBe("VERIFY_REQUIRED");
    // the reader "loses power" here: it never sends /verify and nobody closes the class

    const report = await tick();
    expect(report.errors).toEqual([]);
    expect(report.autoClosed).toBeGreaterThanOrEqual(1);
    expect(report.expiredVerifications).toBeGreaterThanOrEqual(1);

    const { data: s } = await db.from("class_sessions").select("id, closed_at, closed_by, status, flags, scheduled_end").eq("session_date", DAY).single();
    sessionId = s!.id;
    expect(s!.closed_by).toBe("system");
    expect(s!.status).toBe("closed");
    expect(new Date(s!.closed_at!).getTime()).toBe(new Date(s!.scheduled_end).getTime());
    expect(s!.flags).toMatchObject({ auto_closed: true });

    const { data: rec } = await db.from("attendance_records").select("check_in_verification, suspected_proxy, final_status").eq("session_id", sessionId).single();
    expect(rec).toMatchObject({ check_in_verification: "timeout", suspected_proxy: true, final_status: "suspected_proxy" });

    const { data: pend } = await db.from("pending_verifications").select("resolved").eq("session_id", sessionId);
    expect(pend!.every((p) => p.resolved)).toBe(true);

    const { data: alerts } = await db.from("alerts").select("type").eq("session_id", sessionId);
    const types = new Set(alerts!.map((a) => a.type));
    expect(types.has("auto_closed")).toBe(true);
    expect(types.has("suspected_proxy")).toBe(true);
  });

  it("is idempotent: a second run changes nothing and adds no alerts", async () => {
    const { count: before } = await db.from("alerts").select("id", { count: "exact", head: true }).eq("session_id", sessionId);
    const report = await tick();
    expect(report.autoClosed).toBe(0);
    expect(report.expiredVerifications).toBe(0);
    const { count: after } = await db.from("alerts").select("id", { count: "exact", head: true }).eq("session_id", sessionId);
    expect(after).toBe(before);
  });
});
