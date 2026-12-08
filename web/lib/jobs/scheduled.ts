import "server-only";
import { after } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { applyEffects, runScheduledChecks } from "@/lib/attendance/engine";
import { loadWorld } from "@/lib/device/world";
import { persistEffects } from "@/lib/device/persist";
import { housekeeping } from "@/lib/device/service";
import { deviceOfflineAlerts } from "./device-offline";

const NIL = "00000000-0000-0000-0000-000000000000";

export interface JobReport {
  at: string;
  rooms: number;
  autoClosed: number;
  expiredVerifications: number;
  alerts: number;
  ms: number;
  errors: string[];
}

/**
 * The scheduled jobs of section 6.6, for every room:
 *  - auto-close classes still open after their scheduled end + check-out grace (closed_by = system)
 *  - "instructor has not opened the class" alerts (start + instructor_late_alert_min)
 *  - pending fingerprint verifications the device never answered → timeout (suspected proxy)
 *  - reader offline during a class → admin alert
 * Idempotent: alerts carry dedupe keys and only open sessions are closed, so running it twice is harmless.
 */
export async function runScheduledJobs(now = new Date()): Promise<JobReport> {
  const t0 = Date.now();
  const db = getAdminSupabase();
  const report: JobReport = { at: now.toISOString(), rooms: 0, autoClosed: 0, expiredVerifications: 0, alerts: 0, ms: 0, errors: [] };

  const { data: rooms, error } = await db.from("rooms").select("id, name, devices(id, name, active, last_seen_at)");
  if (error) throw new Error(`jobs rooms: ${error.message}`);

  for (const room of rooms ?? []) {
    report.rooms++;
    try {
      const devices = (room.devices ?? []) as { id: string; name: string; active: boolean; last_seen_at: string | null }[];
      const device = devices.find((d) => d.active) ?? devices[0] ?? null;
      const place = { deviceId: device?.id ?? NIL, roomId: room.id, now };
      const before = await loadWorld(db, { id: place.deviceId, roomId: room.id }, now);
      const openBefore = before.sessions.filter((s) => !s.closedAt).length;
      const pendingBefore = before.pending.filter((p) => !p.resolved).length;

      const hk = await housekeeping(db, place, before);
      report.autoClosed += openBefore - hk.world.sessions.filter((s) => !s.closedAt).length;
      report.expiredVerifications += pendingBefore - hk.world.pending.filter((p) => !p.resolved).length;
      report.alerts += hk.alerts.length;

      const effects = runScheduledChecks(hk.world, now);
      if (device) {
        effects.push(...deviceOfflineAlerts(
          { id: device.id, name: device.name, active: device.active, lastSeenAt: device.last_seen_at ? new Date(device.last_seen_at) : null },
          room.name, hk.world.slots, now,
        ));
      }
      if (effects.length) {
        const stored = await persistEffects(db, { deviceId: place.deviceId, roomId: room.id, actorId: null }, effects);
        report.alerts += stored.length;
        report.autoClosed += hk.world.sessions.filter((s) => !s.closedAt).length - applyEffects(hk.world, effects).sessions.filter((s) => !s.closedAt).length;
      }
    } catch (err) {
      const msg = `${room.name}: ${err instanceof Error ? err.message : String(err)}`;
      console.error("[jobs]", msg);
      report.errors.push(msg);
    }
  }
  report.ms = Date.now() - t0;
  return report;
}

/** At most one run per 30 s per server process, after the current response (device heartbeats call this). */
const g = globalThis as typeof globalThis & { __jobsLastRun?: number; __jobsRunning?: boolean };
export function runScheduledJobsSoon(minGapMs = 30_000) {
  const now = Date.now();
  if (g.__jobsRunning || now - (g.__jobsLastRun ?? 0) < minGapMs) return;
  g.__jobsLastRun = now;
  g.__jobsRunning = true;
  after(async () => {
    try {
      const r = await runScheduledJobs();
      if (r.autoClosed || r.expiredVerifications || r.alerts || r.errors.length) console.log("[jobs]", JSON.stringify(r));
    } catch (err) {
      console.error("[jobs] failed", err);
    } finally {
      g.__jobsRunning = false;
    }
  });
}
