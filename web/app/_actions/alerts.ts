"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actAs, type ActionResult } from "@/lib/admin/action";
import { getServerSupabase } from "@/lib/supabase/server";

/**
 * Mark alerts as read: the given ids, or every unread alert the caller receives
 * (admins: alerts for all admins; instructors: their own). RLS limits instructors to their alerts.
 */
export async function markAlertsRead(ids: string[] | "all"): Promise<ActionResult> {
  return actAs(["admin", "instructor"], "markAlertsRead", async (actor) => {
    const db = await getServerSupabase();
    let q = db.from("alerts").update({ read_at: new Date().toISOString() }).is("read_at", null);
    if (ids === "all") q = actor.role === "admin" ? q.is("recipient_id", null) : q.eq("recipient_id", actor.id);
    else q = q.in("id", z.array(z.uuid()).max(500).parse(ids));
    const { data, error } = await q.select("id");
    if (error) throw new Error(error.message);
    revalidatePath(actor.role === "admin" ? "/admin" : "/instructor", "layout");
    const n = data?.length ?? 0;
    return { ok: true, message: n === 0 ? "Nothing to mark." : `${n} alert${n === 1 ? "" : "s"} marked as read.` };
  });
}
