"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actAs, ActionError, type ActionResult } from "@/lib/admin/action";
import { closeSessionFromWeb, overrideAttendance, setCheckoutFromWeb, setHighSecurityFromWeb } from "@/lib/attendance/session-actions";
import { reviewProxyRecord } from "@/lib/attendance/review";
import { getServerSupabase } from "@/lib/supabase/server";

/** Session controls and record decisions, for the course's instructor and for admins. */
const STAFF = ["instructor", "admin"] as const;
const id = z.uuid();
const refresh = () => { revalidatePath("/instructor", "layout"); revalidatePath("/admin", "layout"); };

export async function closeSessionAction(sessionId: string): Promise<ActionResult> {
  return actAs([...STAFF], "closeSession", async (actor) => {
    const r = await closeSessionFromWeb(id.parse(sessionId), actor);
    refresh();
    return { ok: true, message: r.message };
  });
}

export async function setCheckoutAction(sessionId: string, value: string): Promise<ActionResult> {
  return actAs([...STAFF], "setCheckout", async (actor) => {
    const v = z.string().regex(/^\d{1,2}:\d{2}$/, "Choose a time, e.g. 12:00").parse(value);
    const r = await setCheckoutFromWeb(id.parse(sessionId), v, actor);
    refresh();
    return { ok: true, message: r.message };
  });
}

export async function setHighSecurityAction(sessionId: string, on: boolean): Promise<ActionResult> {
  return actAs([...STAFF], "setHighSecurity", async (actor) => {
    const r = await setHighSecurityFromWeb(id.parse(sessionId), z.boolean().parse(on), actor);
    refresh();
    return { ok: true, message: r.message };
  });
}

const overrideInput = z.object({
  status: z.enum(["present", "late", "no_checkout", "absent"]).nullable(),
  reason: z.string().trim().min(3, "Give a short reason; it is kept in the audit log.").max(300),
});

export async function overrideAction(recordId: string, raw: unknown): Promise<ActionResult> {
  return actAs([...STAFF], "override", async (actor) => {
    const { status, reason } = overrideInput.parse(raw);
    const r = await overrideAttendance(await getServerSupabase(), actor, id.parse(recordId), status, reason);
    refresh();
    return { ok: true, message: r.message };
  });
}

const reviewInput = z.object({
  decision: z.enum(["confirmed", "cleared"]),
  note: z.string().trim().min(3, "Write a short note explaining the decision.").max(500),
});

export async function reviewProxyAction(recordId: string, raw: unknown): Promise<ActionResult> {
  return actAs([...STAFF], "reviewProxy", async (actor) => {
    const { decision, note } = reviewInput.parse(raw);
    const r = await reviewProxyRecord(await getServerSupabase(), actor.id, id.parse(recordId), decision, note);
    if (!r.ok) throw new ActionError(r.error);
    refresh();
    return {
      ok: true,
      message: decision === "confirmed" ? `Confirmed: ${r.studentName} is counted absent for that class.` : `Cleared: ${r.studentName}'s attendance counts normally.`,
    };
  });
}
