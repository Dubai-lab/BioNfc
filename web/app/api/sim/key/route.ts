import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { forgetKey, rememberKey } from "@/lib/device/sim-keys";

/** POST { device_id, key } — let the simulator drive another device. DELETE ?device_id= — forget it. Admin only. */
async function admin() {
  const p = await getCurrentProfile();
  return p?.role === "admin";
}

export async function POST(req: Request) {
  if (!(await admin())) return Response.json({ error: "Admins only", code: "forbidden" }, { status: 403 });
  const parsed = z.object({ device_id: z.uuid(), key: z.string().trim().min(10).max(200) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Paste the full device key", code: "invalid_request" }, { status: 400 });
  const ok = await rememberKey(parsed.data.device_id, parsed.data.key);
  if (!ok) return Response.json({ error: "That key does not belong to this device", code: "wrong_key" }, { status: 400 });
  return Response.json({ ok: true });
}

export async function DELETE(req: Request) {
  if (!(await admin())) return Response.json({ error: "Admins only", code: "forbidden" }, { status: 403 });
  const id = new URL(req.url).searchParams.get("device_id");
  if (!id || !z.uuid().safeParse(id).success) return Response.json({ error: "device_id required", code: "invalid_request" }, { status: 400 });
  await forgetKey(id);
  return Response.json({ ok: true });
}
