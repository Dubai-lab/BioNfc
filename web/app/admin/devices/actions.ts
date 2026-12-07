"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { act, ActionError, bumpRoster, dbError, type ActionResult } from "@/lib/admin/action";
import { writeAudit } from "@/lib/audit";
import { forgetDeviceCache } from "@/lib/device/auth";
import { generateDeviceKey } from "@/lib/device-key";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { getServerSupabase } from "@/lib/supabase/server";

const touch = (id?: string) => {
  revalidatePath("/admin/devices");
  if (id) revalidatePath(`/admin/devices/${id}`);
  revalidatePath("/admin");
  revalidatePath("/admin/timetable");
};

// ---------------------------------------------------------------- rooms

const roomSchema = z.object({
  name: z.string().trim().min(1, "Enter the room name").max(60),
  building: z.string().trim().max(60).optional().or(z.literal("")),
});

export async function saveRoom(id: string | null, input: unknown): Promise<ActionResult> {
  return act("saveRoom", async (actor) => {
    if (id) z.uuid().parse(id);
    const v = roomSchema.parse(input);
    const row = { name: v.name, building: v.building || null };
    const db = await getServerSupabase();
    const { data, error } = id ? await db.from("rooms").update(row).eq("id", id).select("id").single() : await db.from("rooms").insert(row).select("id").single();
    if (error) dbError(error, { name: `There is already a room called ${v.name}.` });
    await writeAudit({ actorId: actor.id, action: id ? "room.update" : "room.create", entity: "room", entityId: data.id, after: row });
    if (id) await bumpRoster(null);
    touch();
    return { ok: true, message: id ? "Room saved." : `${v.name} added.` };
  });
}

export async function deleteRoom(id: string): Promise<ActionResult> {
  return act("deleteRoom", async (actor) => {
    z.uuid().parse(id);
    const db = await getServerSupabase();
    const [{ count: slots }, { count: devices }] = await Promise.all([
      db.from("timetable_slots").select("id", { count: "exact", head: true }).eq("room_id", id),
      db.from("devices").select("id", { count: "exact", head: true }).eq("room_id", id),
    ]);
    if ((slots ?? 0) > 0) throw new ActionError("The timetable still uses this room. Move or remove those slots first.");
    if ((devices ?? 0) > 0) throw new ActionError("A device is installed in this room. Move the device first.");
    const { error } = await db.from("rooms").delete().eq("id", id);
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "room.delete", entity: "room", entityId: id });
    touch();
    return { ok: true, message: "Room removed." };
  });
}

// ---------------------------------------------------------------- devices

const deviceSchema = z.object({
  name: z.string().trim().min(2, "Enter a device name").max(60),
  room_id: z.uuid().nullable().or(z.literal("").transform(() => null)),
  fp_capacity: z.coerce.number().int().min(1, "Capacity is at least 1").max(3000, "Capacity is at most 3000"),
});

/** Creates the device and returns its key. The key is shown once; only its hash is stored. */
export async function createDevice(input: unknown): Promise<ActionResult<{ id: string; key: string }>> {
  return act("createDevice", async (actor) => {
    const v = deviceSchema.parse(input);
    const db = await getServerSupabase();
    const { data, error } = await db.from("devices").insert(v).select("id").single();
    if (error) dbError(error, { name: `There is already a device called ${v.name}.` });
    const key = generateDeviceKey();
    const { error: kErr } = await getAdminSupabase().from("device_keys").insert({ device_id: data.id, key_hash: key.hash, key_prefix: key.prefix });
    if (kErr) {
      await db.from("devices").delete().eq("id", data.id);
      throw new Error(`device key: ${kErr.message}`);
    }
    await writeAudit({ actorId: actor.id, action: "device.create", entity: "device", entityId: data.id, after: { ...v, key_prefix: key.prefix } });
    touch();
    return { ok: true, data: { id: data.id, key: key.key }, message: `${v.name} created.` };
  });
}

export async function updateDevice(id: string, input: unknown): Promise<ActionResult> {
  return act("updateDevice", async (actor) => {
    z.uuid().parse(id);
    const v = deviceSchema.extend({ active: z.boolean() }).parse(input);
    const db = await getServerSupabase();
    const { data: before } = await db.from("devices").select("name, room_id, fp_capacity, active, stored_templates").eq("id", id).maybeSingle();
    if (!before) throw new ActionError("That device no longer exists.");
    const { count: maxSlot } = await db.from("fingerprints").select("id", { count: "exact", head: true }).eq("device_id", id).gt("slot", v.fp_capacity);
    if ((maxSlot ?? 0) > 0) throw new ActionError(`Some fingerprints use slots above ${v.fp_capacity}. Delete them first or keep a larger capacity.`);
    const { error } = await db.from("devices").update(v).eq("id", id);
    if (error) dbError(error, { name: `There is already a device called ${v.name}.` });
    forgetDeviceCache(); // a disabled device is refused from its next request
    await writeAudit({ actorId: actor.id, action: v.active !== before.active ? (v.active ? "device.enable" : "device.disable") : "device.update", entity: "device", entityId: id, before, after: v });
    await bumpRoster(id);
    touch(id);
    return { ok: true, message: "Device saved." };
  });
}

export async function regenerateDeviceKey(id: string): Promise<ActionResult<{ key: string }>> {
  return act("regenerateDeviceKey", async (actor) => {
    z.uuid().parse(id);
    const key = generateDeviceKey();
    const admin = getAdminSupabase();
    const { error } = await admin.from("device_keys").upsert({ device_id: id, key_hash: key.hash, key_prefix: key.prefix, created_at: new Date().toISOString() }, { onConflict: "device_id" });
    if (error) throw new Error(`device key: ${error.message}`);
    forgetDeviceCache(); // the old key stops working now
    await writeAudit({ actorId: actor.id, action: "device.key_regenerated", entity: "device", entityId: id, after: { key_prefix: key.prefix } });
    touch(id);
    return { ok: true, data: { key: key.key }, message: "New key created. The old key no longer works." };
  });
}

export async function deleteDevice(id: string): Promise<ActionResult> {
  return act("deleteDevice", async (actor) => {
    z.uuid().parse(id);
    const db = await getServerSupabase();
    const { data: d } = await db.from("devices").select("name, last_seen_at").eq("id", id).maybeSingle();
    if (!d) throw new ActionError("That device no longer exists.");
    if (d.last_seen_at) throw new ActionError("This device has already been used. Disable it instead, so its history stays linked.");
    const { error } = await db.from("devices").delete().eq("id", id);
    if (error) dbError(error);
    forgetDeviceCache();
    await writeAudit({ actorId: actor.id, action: "device.delete", entity: "device", entityId: id, before: d });
    touch();
    return { ok: true, message: `${d.name} deleted.` };
  });
}

const COMMANDS = ["SYNC_TIME", "SYNC_ROSTER", "REBOOT", "EMPTY_DATABASE"] as const;

export async function sendDeviceCommand(id: string, type: (typeof COMMANDS)[number], confirmText?: string): Promise<ActionResult> {
  return act("sendDeviceCommand", async (actor) => {
    z.uuid().parse(id);
    z.enum(COMMANDS).parse(type);
    if (type === "EMPTY_DATABASE" && confirmText?.trim().toUpperCase() !== "EMPTY") throw new ActionError("Type EMPTY to confirm.");
    const db = await getServerSupabase();
    const { data: d } = await db.from("devices").select("name, active").eq("id", id).maybeSingle();
    if (!d) throw new ActionError("That device no longer exists.");
    if (!d.active) throw new ActionError(`${d.name} is disabled.`);
    const { data, error } = await db.from("device_commands").insert({ device_id: id, type, payload: {}, created_by: actor.id }).select("id").single();
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: `command.${type.toLowerCase()}`, entity: "device_command", entityId: data.id, after: { device_id: id } });
    touch(id);
    const what = { SYNC_TIME: "Time sync", SYNC_ROSTER: "Roster download", REBOOT: "Restart", EMPTY_DATABASE: "Empty the fingerprint sensor" }[type];
    return { ok: true, message: `${what} sent to ${d.name}. It runs at the device's next poll (every few seconds when online).` };
  });
}
