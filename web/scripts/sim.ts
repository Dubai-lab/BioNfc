/**
 * Command-line device simulator: calls the real /api/device/* endpoints as "Room B Device"
 * (SIM_DEVICE_KEY from .env.local) and prints the 20x4 LCD. Needs `npm run dev` running.
 *
 *   npm run sim -- config
 *   npm run sim -- heartbeat
 *   npm run sim -- tap A1B2C3D4 [--at 08:03] [--date 2027-01-11] [--force]
 *   npm run sim -- finger 2 [--at 07:58] [--code 101]
 *   npm run sim -- verify <token> <slot|none>
 *   npm run sim -- action <slot> set_checkout 1200 | high_security | close
 *   npm run sim -- commands
 *   npm run sim -- demo [--date 2027-01-11] [--keep]     a whole class, then removes what it created
 *
 * --at / --date set the dev-only test clock (DEV_TEST_CLOCK=true on the server).
 */
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { kigaliDate, kigaliToUtc } from "../lib/time";

config({ path: ".env.local", quiet: true });
const BASE = process.env.API_BASE ?? "http://localhost:3000";
const KEY = process.env.SIM_DEVICE_KEY;
if (!KEY) {
  console.error("SIM_DEVICE_KEY is missing from web/.env.local. Run npm run seed first.");
  process.exit(1);
}

// ------------------------------------------------------------------ arguments
const argv = process.argv.slice(2);
const flags: Record<string, string | true> = {};
const pos: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) {
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      flags[a.slice(2)] = next;
      i++;
    } else flags[a.slice(2)] = true;
  } else pos.push(a);
}
const date = typeof flags.date === "string" ? flags.date : kigaliDate();
const clockAt = (hhmm?: string) => (hhmm ? kigaliToUtc(date, hhmm).toISOString() : undefined);
const eventIds: string[] = [];

// ------------------------------------------------------------------ http + printing
type Json = Record<string, unknown>;

async function call(method: "GET" | "POST", path: string, body?: Json, opts: { clock?: string; force?: boolean } = {}) {
  const headers: Record<string, string> = { "X-Device-Key": KEY!, "Content-Type": "application/json" };
  if (opts.clock) headers["X-Test-Clock"] = opts.clock;
  if (opts.force) headers["X-Force-Verify"] = "1";
  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/device${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    console.error(`Cannot reach ${BASE}. Is npm run dev running?`);
    process.exit(1);
  }
  const ms = Math.round(performance.now() - t0);
  return { status: res.status, ms, json: (await res.json()) as Json };
}

const LED = { green: "\x1b[32m● green\x1b[0m", red: "\x1b[31m● red\x1b[0m", none: "○ off" } as const;

function show(title: string, r: { status: number; ms: number; json: Json }) {
  const j = r.json;
  console.log(`\n${title}`);
  if (Array.isArray(j.lcd)) {
    const lines = [0, 1, 2, 3].map((i) => String((j.lcd as string[])[i] ?? "").padEnd(20).slice(0, 20));
    console.log(`  ┌${"─".repeat(20)}┐`);
    for (const l of lines) console.log(`  │${l}│`);
    console.log(`  └${"─".repeat(20)}┘`);
    const extra = [j.reason && `reason ${j.reason}`, j.verify_token && `token ${j.verify_token}`, j.duplicate && "duplicate"].filter(Boolean).join(" · ");
    console.log(`  ${j.result}  ${LED[(j.led as keyof typeof LED) ?? "none"]}  beep ${j.beep}  ${r.ms} ms${extra ? `  (${extra})` : ""}`);
  } else {
    console.log(`  HTTP ${r.status} · ${r.ms} ms`);
    console.log(JSON.stringify(j, null, 2).replace(/^/gm, "  "));
  }
  return j;
}

const ev = () => {
  const id = randomUUID();
  eventIds.push(id);
  return id;
};

const scan = (credential: { type: "card" | "fingerprint"; value: string }, at?: string, extra: Json = {}, force = false) => {
  const clock = clockAt(at);
  return call("POST", "/scan", { event_id: ev(), credential, ...(clock ? { device_time: clock } : {}), ...extra }, { clock, force });
};
const verify = (token: string, slot: number | null, at?: string) =>
  call("POST", "/verify", { event_id: ev(), verify_token: token, fingerprint_slot: slot, ...(slot === null ? { reason: "timeout" } : {}), duration_ms: 3500 }, { clock: clockAt(at) });
const action = (slot: number, act: string, value?: string, at?: string) =>
  call("POST", "/instructor/action", { event_id: ev(), fingerprint_slot: slot, action: act, ...(value ? { value } : {}) }, { clock: clockAt(at) });

// ------------------------------------------------------------------ commands
const at = typeof flags.at === "string" ? flags.at : undefined;
const [cmd, a1, a2, a3] = pos;

async function main() {
  switch (cmd) {
    case "config": {
      const r = await call("GET", "/config", undefined, { clock: clockAt(at) });
      const j = r.json as Json & { roster?: Json[]; today?: Json[] };
      if (r.status !== 200) show("config", r);
      else {
        console.log(`\n${(j.device as Json).name} · roster v${j.roster_version} · ${r.ms} ms`);
        console.log("\nToday:");
        for (const t of j.today ?? []) console.log(`  ${t.course_code} ${t.course_name}  ${t.start_local}–${t.end_local}  ${t.session ? `session ${(t.session as Json).status}` : "not opened"}`);
        console.log("\nRoster:");
        for (const p of j.roster ?? []) console.log(`  ${String(p.name_lcd).padEnd(20)} ${String(p.role).padEnd(10)} card ${String(p.card_uid ?? "-").padEnd(10)} slot ${p.fp_slot ?? "-"}`);
      }
      break;
    }
    case "heartbeat":
      show("heartbeat", await call("POST", "/heartbeat", { firmware: "sim-cli", wifi_rssi: -60, sd_free_mb: 3800, stored_templates: 3, queue_length: 0, uptime_s: 60 }));
      break;
    case "tap":
      if (!a1) throw new Error("usage: tap <UID>");
      show(`tap ${a1}${at ? ` at ${at}` : ""}`, await scan({ type: "card", value: a1 }, at, {}, flags.force === true));
      break;
    case "finger":
      if (!a1) throw new Error("usage: finger <slot>");
      show(`finger slot ${a1}${at ? ` at ${at}` : ""}`, await scan({ type: "fingerprint", value: a1 }, at, typeof flags.code === "string" ? { keypad_input: flags.code } : {}));
      break;
    case "verify":
      if (!a1 || !a2) throw new Error("usage: verify <token> <slot|none>");
      show("verify", await verify(a1, a2 === "none" ? null : Number(a2), at));
      break;
    case "action":
      if (!a1 || !a2) throw new Error("usage: action <slot> set_checkout <HHMM> | high_security | close");
      show(`${a2}`, await action(Number(a1), a2, a3, at));
      break;
    case "commands":
      show("commands", await call("GET", "/commands"));
      break;
    case "demo":
      await demo();
      break;
    default:
      console.log("usage: npm run sim -- config | heartbeat | tap <UID> | finger <slot> | verify <token> <slot|none> | action <slot> <action> [value] | commands | demo");
  }
}

/** A whole class: open, honest verified check-in, set check-out, borrowed card caught, close. */
async function demo() {
  if (typeof flags.date !== "string") {
    console.error("demo needs --date YYYY-MM-DD on a Monday (English 101 08:00–13:00), e.g. --date 2027-01-11");
    process.exit(1);
  }
  const cfg = await call("GET", "/config", undefined, { clock: clockAt("07:00") });
  const roster = (cfg.json.roster ?? []) as { name_lcd: string; role: string; card_uid: string; fp_slot: number }[];
  const eric = roster.find((p) => p.role === "instructor");
  const jean = roster.find((p) => p.role === "student");
  const grace = roster.find((p) => p.role === "admin");
  if (!eric || !jean || !grace) throw new Error("demo needs the seeded instructor, student and admin");
  console.log(`Demo on ${date}: ${eric.name_lcd} teaches, ${jean.name_lcd} attends, ${grace.name_lcd} plays the friend with the borrowed card.`);

  show("07:55  student taps before the class is open", await scan({ type: "card", value: jean.card_uid }, "07:55"));
  const open = show("07:58  instructor scans a finger", await scan({ type: "fingerprint", value: String(eric.fp_slot) }, "07:58"));
  if (open.result !== "SESSION_OPENED") throw new Error("the class did not open; is there already a session on that date?");
  const v1 = show("08:03  student taps (verification forced)", await scan({ type: "card", value: jean.card_uid }, "08:03", {}, true));
  show("08:03  the student's own finger", await verify(String(v1.verify_token), jean.fp_slot, "08:03"));
  show("10:00  * + finger + 1200#", await action(eric.fp_slot, "set_checkout", "1200", "10:00"));
  const v2 = show("12:05  the student's card again (verification forced)", await scan({ type: "card", value: jean.card_uid }, "12:05", {}, true));
  show("12:05  someone else's finger", await verify(String(v2.verify_token), grace.fp_slot, "12:05"));
  show("12:10  instructor scans again", await scan({ type: "fingerprint", value: String(eric.fp_slot) }, "12:10"));

  if (flags.keep === true) {
    console.log("\n--keep: the session stays in the database.");
    return;
  }
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const sessionId = String(open.session_id);
  await db.from("scan_events").delete().in("event_id", eventIds);
  await db.from("scan_events").delete().eq("session_id", sessionId);
  await db.from("alerts").delete().eq("session_id", sessionId);
  await db.from("audit_log").delete().eq("entity_id", sessionId);
  await db.from("card_flags").delete().eq("card_uid", jean.card_uid).gte("created_at", new Date(Date.now() - 10 * 60_000).toISOString());
  await db.from("class_sessions").delete().eq("id", sessionId);
  console.log("\nDemo data removed (use --keep to look at it on the website).");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
