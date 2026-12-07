import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { devToolsEnabled } from "@/lib/device/auth";
import { simKeys } from "@/lib/device/sim-keys";

/**
 * POST /api/sim/call — the simulator's way to reach the REAL device API.
 * Admin only. Adds the device key server-side (the browser never holds it), forwards to
 * /api/device/<path> over HTTP, and returns { status, ms, json }.
 */
const PATH = /^\/(config|scan|verify|instructor\/action|events\/batch|commands|commands\/[0-9a-f-]{36}\/result|heartbeat)$/;

const callSchema = z.object({
  device_id: z.uuid(),
  method: z.enum(["GET", "POST"]),
  path: z.string().regex(PATH, "not a device API path"),
  body: z.unknown().optional(),
  clock: z.iso.datetime({ offset: true }).optional(),
  force: z.boolean().optional(),
});

export async function POST(req: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return Response.json({ error: "Sign in again", code: "unauthenticated" }, { status: 401 });
  if (profile.role !== "admin") return Response.json({ error: "Admins only", code: "forbidden" }, { status: 403 });

  const parsed = callSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return Response.json({ error: `${issue?.path.join(".") || "body"}: ${issue?.message}`, code: "invalid_request" }, { status: 400 });
  }
  const call = parsed.data;

  const key = (await simKeys())[call.device_id];
  if (!key) return Response.json({ error: "No key for this device in the simulator", code: "no_key" }, { status: 409 });

  const headers: Record<string, string> = { "X-Device-Key": key, "Content-Type": "application/json" };
  if (devToolsEnabled()) {
    if (call.clock) headers["X-Test-Clock"] = call.clock;
    if (call.force) headers["X-Force-Verify"] = "1";
  }

  const t0 = performance.now();
  try {
    const res = await fetch(new URL(`/api/device${call.path}`, req.url), {
      method: call.method,
      headers,
      body: call.method === "POST" ? JSON.stringify(call.body ?? {}) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const ms = Math.round(performance.now() - t0);
    const json = await res.json().catch(() => ({ error: "The server did not answer with JSON", code: "bad_response" }));
    return Response.json({ status: res.status, ms, json });
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    const timeout = err instanceof Error && err.name === "TimeoutError";
    return Response.json({ status: 0, ms, json: { error: timeout ? "No answer within 15 s" : "Could not reach the device API", code: timeout ? "timeout" : "network" } });
  }
}
