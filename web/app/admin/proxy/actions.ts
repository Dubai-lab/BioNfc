"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { act, ActionError, type ActionResult } from "@/lib/admin/action";
import { reviewProxyRecord } from "@/lib/attendance/review";
import { getServerSupabase } from "@/lib/supabase/server";

const input = z.object({
  decision: z.enum(["confirmed", "cleared"]),
  note: z.string().trim().min(3, "Write a short note explaining the decision.").max(500),
});

export async function reviewProxy(recordId: string, raw: unknown): Promise<ActionResult> {
  return act("reviewProxy", async (actor) => {
    z.uuid().parse(recordId);
    const { decision, note } = input.parse(raw);
    const r = await reviewProxyRecord(await getServerSupabase(), actor.id, recordId, decision, note);
    if (!r.ok) throw new ActionError(r.error);
    revalidatePath("/admin/proxy");
    revalidatePath("/admin");
    return {
      ok: true,
      message: decision === "confirmed" ? `Confirmed: ${r.studentName} is counted absent for that class.` : `Cleared: ${r.studentName}'s attendance counts normally and the card flag is lifted.`,
    };
  });
}
