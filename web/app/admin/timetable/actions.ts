"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { act, ActionError, bumpRoster, dbError, type ActionResult } from "@/lib/admin/action";
import { WEEKDAYS_LONG } from "@/lib/admin/queries";
import { writeAudit } from "@/lib/audit";
import { getServerSupabase } from "@/lib/supabase/server";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Times look like 08:00");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().or(z.literal("").transform(() => null));

const slotSchema = z
  .object({
    course_id: z.uuid("Choose a course"),
    room_id: z.uuid("Choose a room"),
    weekday: z.coerce.number().int().min(1).max(7),
    start_time: time,
    end_time: time,
    valid_from: date,
    valid_to: date,
  })
  .refine((s) => s.end_time > s.start_time, { message: "The class must end after it starts", path: ["end_time"] })
  .refine((s) => !s.valid_from || !s.valid_to || s.valid_to >= s.valid_from, { message: "\"Until\" must be on or after \"From\"", path: ["valid_to"] });

const overlapsDates = (a: { valid_from: string | null; valid_to: string | null }, b: { valid_from: string | null; valid_to: string | null }) =>
  (a.valid_to === null || b.valid_from === null || b.valid_from <= a.valid_to) && (b.valid_to === null || a.valid_from === null || a.valid_from <= b.valid_to);

export async function saveSlot(id: string | null, input: unknown): Promise<ActionResult> {
  return act("saveSlot", async (actor) => {
    if (id) z.uuid().parse(id);
    const v = slotSchema.parse(input);
    const db = await getServerSupabase();

    // one class per room at a time
    const { data: same, error } = await db
      .from("timetable_slots")
      .select("id, start_time, end_time, valid_from, valid_to, courses(code, name)")
      .eq("room_id", v.room_id)
      .eq("weekday", v.weekday);
    if (error) throw new Error(error.message);
    const clash = (same ?? []).find((s) => s.id !== id && s.start_time.slice(0, 5) < v.end_time && v.start_time < s.end_time.slice(0, 5) && overlapsDates(s, v));
    if (clash) {
      const c = clash.courses as unknown as { code: string; name: string };
      throw new ActionError(`The room is already used on ${WEEKDAYS_LONG[v.weekday]} ${clash.start_time.slice(0, 5)}–${clash.end_time.slice(0, 5)} by ${c.code} ${c.name}.`);
    }

    const { data: before } = id ? await db.from("timetable_slots").select("*").eq("id", id).maybeSingle() : { data: null };
    if (id && !before) throw new ActionError("That slot no longer exists.");
    const { data, error: wErr } = id
      ? await db.from("timetable_slots").update(v).eq("id", id).select("id").single()
      : await db.from("timetable_slots").insert(v).select("id").single();
    if (wErr) dbError(wErr);
    await writeAudit({ actorId: actor.id, action: id ? "timetable.update" : "timetable.create", entity: "timetable_slot", entityId: data.id, before, after: v });
    await bumpRoster(null);
    revalidatePath("/admin/timetable");
    revalidatePath(`/admin/courses/${v.course_id}`);
    revalidatePath("/admin/courses");
    return { ok: true, message: id ? "Slot updated." : "Slot added." };
  });
}

export async function deleteSlot(id: string): Promise<ActionResult> {
  return act("deleteSlot", async (actor) => {
    z.uuid().parse(id);
    const db = await getServerSupabase();
    const { data: before } = await db.from("timetable_slots").select("*").eq("id", id).maybeSingle();
    if (!before) throw new ActionError("That slot no longer exists.");
    const { error } = await db.from("timetable_slots").delete().eq("id", id);
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "timetable.delete", entity: "timetable_slot", entityId: id, before });
    await bumpRoster(null);
    revalidatePath("/admin/timetable");
    revalidatePath(`/admin/courses/${before.course_id}`);
    revalidatePath("/admin/courses");
    return { ok: true, message: "Slot removed. Past sessions keep their records." };
  });
}
