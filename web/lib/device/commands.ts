import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { lcd } from "@/lib/attendance/lcd";
import type { DeviceCtx } from "./auth";
import { DeviceError } from "./http";
import { cardUid } from "./schemas";

const REDELIVER_AFTER_MS = 2 * 60_000; // a command "sent" but never answered (device rebooted) is sent again
const EXPIRE_AFTER_MS = 24 * 3600_000;

/** GET /api/device/commands — pending commands, oldest first. Marks them as sent. */
export async function listCommands(ctx: DeviceCtx) {
  const db = getAdminSupabase();
  const now = Date.now();

  const { error: expErr } = await db
    .from("device_commands")
    .update({ status: "expired", completed_at: new Date().toISOString(), error: "Not picked up within 24 h" })
    .eq("device_id", ctx.device.id)
    .in("status", ["pending", "sent"])
    .lt("created_at", new Date(now - EXPIRE_AFTER_MS).toISOString());
  if (expErr) throw new Error(`expire commands: ${expErr.message}`);

  const { data, error } = await db
    .from("device_commands")
    .select("id, type, payload, status, created_at, sent_at")
    .eq("device_id", ctx.device.id)
    .in("status", ["pending", "sent"])
    .order("created_at")
    .limit(10);
  if (error) throw new Error(`commands: ${error.message}`);

  const due = (data ?? []).filter((c) => c.status === "pending" || !c.sent_at || now - new Date(c.sent_at).getTime() > REDELIVER_AFTER_MS);
  if (due.length) {
    const { error: upErr } = await db.from("device_commands").update({ status: "sent", sent_at: new Date().toISOString() }).in("id", due.map((c) => c.id));
    if (upErr) throw new Error(`mark sent: ${upErr.message}`);
  }
  return { commands: due.map((c) => ({ id: c.id, type: c.type, payload: c.payload, created_at: c.created_at })) };
}

async function bumpRoster(db: SupabaseClient, deviceId: string | null) {
  // A card belongs to everyone's roster, so a card change bumps every device.
  const q = db.from("devices").select("id, roster_version");
  const { data, error } = deviceId ? await q.eq("id", deviceId) : await q;
  if (error) throw new Error(`roster version: ${error.message}`);
  for (const d of data ?? []) {
    const { error: e } = await db.from("devices").update({ roster_version: d.roster_version + 1 }).eq("id", d.id);
    if (e) throw new Error(`roster bump: ${e.message}`);
  }
}

async function audit(db: SupabaseClient, row: Record<string, unknown>) {
  const { error } = await db.from("audit_log").insert(row);
  if (error) console.error("[device-api] audit", error.message);
}

/** POST /api/device/commands/{id}/result */
export async function completeCommand(
  ctx: DeviceCtx,
  id: string,
  body: { status: "in_progress" | "done" | "failed"; data?: Record<string, unknown>; error?: string },
) {
  const db = getAdminSupabase();
  const { data: cmd, error } = await db
    .from("device_commands")
    .select("id, device_id, type, payload, status, target_profile_id, created_by")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`command: ${error.message}`);
  if (!cmd || cmd.device_id !== ctx.device.id) throw new DeviceError("command_not_found", "No such command for this device", 404);
  if (["done", "failed", "expired", "cancelled"].includes(cmd.status)) {
    return { ok: true, already: true, status: cmd.status };
  }

  const payload = (cmd.payload ?? {}) as Record<string, unknown>;
  const finish = async (status: "done" | "failed", extra: { result?: unknown; error?: string | null } = {}) => {
    const { error: e } = await db
      .from("device_commands")
      .update({ status, completed_at: new Date().toISOString(), result: extra.result ?? body.data ?? null, error: extra.error ?? body.error ?? null })
      .eq("id", id);
    if (e) throw new Error(`finish command: ${e.message}`);
  };

  if (body.status === "in_progress") {
    const { error: e } = await db.from("device_commands").update({ status: "in_progress" }).eq("id", id);
    if (e) throw new Error(`progress: ${e.message}`);
    return { ok: true, status: "in_progress" };
  }

  if (body.status === "failed") {
    await finish("failed");
    return { ok: true, status: "failed", lcd: lcd("Failed", (body.error ?? "").slice(0, 20), "", "") };
  }

  // done → apply the change on the server side
  const profileId = (payload.profile_id as string | undefined) ?? cmd.target_profile_id;
  if (typeof body.data?.stored_templates === "number") {
    await db.from("devices").update({ stored_templates: body.data.stored_templates }).eq("id", ctx.device.id);
  }

  switch (cmd.type) {
    case "ENROLL": {
      const slot = Number(payload.slot);
      if (!profileId || !Number.isInteger(slot)) throw new DeviceError("bad_command", "ENROLL command is missing slot or profile", 422);
      const del1 = await db.from("fingerprints").delete().eq("device_id", ctx.device.id).eq("slot", slot);
      const del2 = await db.from("fingerprints").delete().eq("device_id", ctx.device.id).eq("profile_id", profileId);
      if (del1.error || del2.error) throw new Error(`enroll cleanup: ${(del1.error ?? del2.error)!.message}`);
      const { error: e } = await db.from("fingerprints").insert({ device_id: ctx.device.id, slot, profile_id: profileId });
      if (e) throw new Error(`enroll: ${e.message}`);
      await finish("done");
      await bumpRoster(db, ctx.device.id);
      await audit(db, { actor_id: cmd.created_by, action: "fingerprint.enroll", entity: "fingerprint", entity_id: `${ctx.device.id}:${slot}`, after: { profile_id: profileId, slot } });
      return { ok: true, status: "done", lcd: lcd("Fingerprint saved", `Slot ${slot}`, "", "") };
    }

    case "READ_CARD": {
      const parsed = cardUid.safeParse(body.data?.uid);
      if (!parsed.success) throw new DeviceError("invalid_uid", "data.uid must be the card UID in hex", 400);
      if (!profileId) throw new DeviceError("bad_command", "READ_CARD command has no target person", 422);
      const uid = parsed.data;
      const { data: existing, error: e1 } = await db.from("cards").select("id, profile_id, active, profiles(full_name)").eq("uid", uid).maybeSingle();
      if (e1) throw new Error(`card lookup: ${e1.message}`);
      if (existing && existing.profile_id !== profileId) {
        const owner = (existing.profiles as unknown as { full_name: string } | null)?.full_name ?? "someone else";
        await finish("failed", { result: { uid }, error: `Card ${uid} already belongs to ${owner}` });
        return { ok: false, status: "failed", code: "card_taken", lcd: lcd("Card already used", uid, "Try another card", "") };
      }
      const { error: e2 } = await db.from("cards").update({ active: false }).eq("profile_id", profileId).eq("active", true).neq("uid", uid);
      if (e2) throw new Error(`deactivate old card: ${e2.message}`);
      const { error: e3 } = existing
        ? await db.from("cards").update({ active: true, assigned_at: new Date().toISOString() }).eq("id", existing.id)
        : await db.from("cards").insert({ uid, profile_id: profileId });
      if (e3) throw new Error(`assign card: ${e3.message}`);
      await finish("done", { result: { uid } });
      await bumpRoster(db, null);
      await audit(db, { actor_id: cmd.created_by, action: "card.assign", entity: "card", entity_id: uid, after: { profile_id: profileId, via: "device" } });
      return { ok: true, status: "done", lcd: lcd("Card saved", uid, "", "") };
    }

    case "DELETE_FINGERPRINT": {
      const slot = Number(payload.slot);
      const { data: before } = await db.from("fingerprints").select("profile_id").eq("device_id", ctx.device.id).eq("slot", slot).maybeSingle();
      const { error: e } = await db.from("fingerprints").delete().eq("device_id", ctx.device.id).eq("slot", slot);
      if (e) throw new Error(`delete fingerprint: ${e.message}`);
      await finish("done");
      await bumpRoster(db, ctx.device.id);
      await audit(db, { actor_id: cmd.created_by, action: "fingerprint.delete", entity: "fingerprint", entity_id: `${ctx.device.id}:${slot}`, before });
      return { ok: true, status: "done", lcd: lcd("Fingerprint deleted", `Slot ${slot}`, "", "") };
    }

    case "EMPTY_DATABASE": {
      const { error: e } = await db.from("fingerprints").delete().eq("device_id", ctx.device.id);
      if (e) throw new Error(`empty database: ${e.message}`);
      await db.from("devices").update({ stored_templates: 0 }).eq("id", ctx.device.id);
      await finish("done");
      await bumpRoster(db, ctx.device.id);
      await audit(db, { actor_id: cmd.created_by, action: "fingerprint.empty_database", entity: "device", entity_id: ctx.device.id });
      return { ok: true, status: "done", lcd: lcd("Sensor emptied", "All fingerprints", "deleted", "") };
    }

    default:
      await finish("done");
      return { ok: true, status: "done" };
  }
}
