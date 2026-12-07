import "server-only";
import { after } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { hashDeviceKey } from "@/lib/device-key";
import { DeviceError } from "./http";

export interface DeviceCtx {
  device: { id: string; name: string; roomId: string | null; roomName: string | null; fpCapacity: number; rosterVersion: number };
  /** Server "now". In development the simulator may send X-Test-Clock to move it. */
  now: Date;
  testClock: boolean;
  forceVerify: boolean;
}

export const devToolsEnabled = () => process.env.NODE_ENV !== "production" && process.env.DEV_TEST_CLOCK === "true";

type DeviceRow = { id: string; name: string; room_id: string | null; fp_capacity: number; roster_version: number; active: boolean; rooms: { name: string } | null };

/**
 * Key-hash → device, cached for 15 s so a burst of scans costs one database round trip.
 * The cache lives on globalThis: Next compiles server actions and route handlers into separate
 * bundles, and a module-level Map would give each its own copy, so the admin's
 * forgetDeviceCache() would never reach the cache the device API reads. Within one server process
 * a new key, a disabled device or a room change applies at once; across several instances
 * (serverless) within 15 s.
 */
const CACHE_MS = 15_000;
type Cache = { keys: Map<string, { row: DeviceRow | null; until: number }>; lastSeenWrite: Map<string, number> };
const g = globalThis as typeof globalThis & { __deviceAuthCache?: Cache };
const shared: Cache = (g.__deviceAuthCache ??= { keys: new Map(), lastSeenWrite: new Map() });
const cache = shared.keys;
const lastSeenWrite = shared.lastSeenWrite;

export function forgetDeviceCache() {
  cache.clear();
}

async function lookup(hash: string): Promise<DeviceRow | null> {
  const hit = cache.get(hash);
  if (hit && hit.until > Date.now()) return hit.row;
  const { data, error } = await getAdminSupabase()
    .from("device_keys")
    .select("devices!inner(id, name, room_id, fp_capacity, roster_version, active, rooms(name))")
    .eq("key_hash", hash)
    .maybeSingle();
  if (error) throw new Error(`device lookup: ${error.message}`);
  const row = (data?.devices as unknown as DeviceRow | undefined) ?? null;
  cache.set(hash, { row, until: Date.now() + (row ? CACHE_MS : 5_000) });
  return row;
}

/** X-Device-Key → device. Keys are compared by SHA-256 hash only and never logged. */
export async function authenticateDevice(req: Request): Promise<DeviceCtx> {
  const key = req.headers.get("x-device-key")?.trim();
  if (!key) throw new DeviceError("missing_device_key", "X-Device-Key header is required", 401);

  const d = await lookup(hashDeviceKey(key));
  if (!d) throw new DeviceError("invalid_device_key", "Unknown device key", 401);
  if (!d.active) throw new DeviceError("device_disabled", "This device has been disabled by the admin", 403);

  let now = new Date();
  let testClock = false;
  const clock = req.headers.get("x-test-clock");
  if (clock && devToolsEnabled()) {
    const t = new Date(clock);
    if (Number.isNaN(t.getTime())) throw new DeviceError("invalid_test_clock", "X-Test-Clock must be an ISO date-time", 400);
    now = t;
    testClock = true;
  }

  // last_seen_at (real clock) is written after the response, at most every 20 s per device.
  if (Date.now() - (lastSeenWrite.get(d.id) ?? 0) > 20_000) {
    lastSeenWrite.set(d.id, Date.now());
    after(async () => {
      const { error } = await getAdminSupabase().from("devices").update({ last_seen_at: new Date().toISOString() }).eq("id", d.id);
      if (error) console.error("[device-api] last_seen_at", error.message);
    });
  }

  return {
    device: { id: d.id, name: d.name, roomId: d.room_id, roomName: d.rooms?.name ?? null, fpCapacity: d.fp_capacity, rosterVersion: d.roster_version },
    now,
    testClock,
    forceVerify: devToolsEnabled() && req.headers.get("x-force-verify") === "1",
  };
}
