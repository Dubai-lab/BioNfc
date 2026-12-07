"use server";

import { revalidatePath } from "next/cache";
import { act, bumpRoster, dbError, type ActionResult } from "@/lib/admin/action";
import { globalSettingsSchema } from "@/lib/admin/settings-fields";
import { writeAudit } from "@/lib/audit";
import { getServerSupabase } from "@/lib/supabase/server";

export async function saveGlobalSettings(input: unknown): Promise<ActionResult> {
  return act("saveGlobalSettings", async (actor) => {
    const v = globalSettingsSchema.parse(input);
    const db = await getServerSupabase();
    const { data: before, error: e1 } = await db.from("settings").select("*").is("course_id", null).single();
    if (e1) throw new Error(e1.message);
    const { error } = await db.from("settings").update(v).eq("id", before.id);
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "settings.global", entity: "settings", entityId: before.id, before, after: v });
    await bumpRoster(null); // devices keep the settings for offline mode
    revalidatePath("/admin/settings");
    revalidatePath("/admin");
    return { ok: true, message: "Settings saved. Devices pick them up at their next sync." };
  });
}
