import { authenticateDevice } from "@/lib/device/auth";
import { guard, readBody, reply } from "@/lib/device/http";
import { heartbeatSchema } from "@/lib/device/schemas";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { runScheduledJobsSoon } from "@/lib/jobs/scheduled";

/** POST /api/device/heartbeat — status every 60 s. A device is "offline" after 2 min without one. */
export async function POST(req: Request) {
  return guard(async () => {
    const ctx = await authenticateDevice(req);
    const body = await readBody(req, heartbeatSchema);
    const db = getAdminSupabase();
    const { error } = await db.from("devices").update({ ...body, last_seen_at: new Date().toISOString() }).eq("id", ctx.device.id);
    if (error) throw new Error(`heartbeat: ${error.message}`);
    const { count, error: cErr } = await db
      .from("device_commands")
      .select("id", { count: "exact", head: true })
      .eq("device_id", ctx.device.id)
      .eq("status", "pending");
    if (cErr) throw new Error(`heartbeat commands: ${cErr.message}`);
    runScheduledJobsSoon(); // heartbeats double as the clock for auto-close and late alerts
    return reply({ ok: true, roster_version: ctx.device.rosterVersion, pending_commands: count ?? 0 }, ctx.now);
  });
}
