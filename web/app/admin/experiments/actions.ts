"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { act, ActionError, bumpRoster, dbError, type ActionResult } from "@/lib/admin/action";
import { writeAudit } from "@/lib/audit";
import { syncRun } from "@/lib/experiments/sync";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { getServerSupabase } from "@/lib/supabase/server";

const touch = (id?: string) => {
  revalidatePath("/admin/experiments");
  if (id) revalidatePath(`/admin/experiments/${id}`);
};

const startSchema = z.object({
  name: z.string().trim().min(3, "Give the run a name, e.g. Shared-card test, Room B").max(80, "The name is too long"),
  session_id: z.uuid().nullable().or(z.literal("").transform(() => null)),
  verify_rate_pct: z.coerce.number().int("Whole numbers only").min(0, "0 to 100").max(100, "0 to 100"),
  notes: z.string().trim().max(500, "Notes are limited to 500 characters").transform((s) => s || null),
});

export async function startExperiment(input: unknown): Promise<ActionResult<{ id: string }>> {
  return act("startExperiment", async (actor) => {
    const v = startSchema.parse(input);
    const db = await getServerSupabase();
    if (v.session_id) {
      const { data: s } = await db.from("class_sessions").select("status").eq("id", v.session_id).maybeSingle();
      if (!s) throw new ActionError("That class no longer exists.");
      if (s.status !== "open") throw new ActionError("That class is no longer open. Pick another, or run the experiment on all classes.");
    }
    const { data, error } = await db
      .from("experiment_runs")
      .insert({ ...v, status: "active", created_by: actor.id })
      .select("id")
      .single();
    if (error) dbError(error, { experiment_one_active: "Another experiment is still running. End it first." });
    await writeAudit({ actorId: actor.id, action: "experiment.start", entity: "experiment_run", entityId: data.id, after: v });
    // devices pick up the experiment's rate for offline decisions with their next /config
    await bumpRoster(null);
    touch(data.id);
    return { ok: true, data: { id: data.id }, message: `Experiment started at ${v.verify_rate_pct}% verification.` };
  });
}

export async function endExperiment(id: string): Promise<ActionResult> {
  return act("endExperiment", async (actor) => {
    z.uuid().parse(id);
    const db = await getServerSupabase();
    const { data: run } = await db.from("experiment_runs").select("status, name").eq("id", id).maybeSingle();
    if (!run) throw new ActionError("That experiment no longer exists.");
    if (run.status !== "active") throw new ActionError("This experiment has already ended.");
    const synced = await syncRun(getAdminSupabase(), id);
    const { error } = await db.from("experiment_runs").update({ status: "completed", ended_at: new Date().toISOString() }).eq("id", id);
    if (error) dbError(error);
    const { count } = await db.from("experiment_attempts").select("id", { count: "exact", head: true }).eq("run_id", id).not("scan_event_id", "is", null);
    await writeAudit({ actorId: actor.id, action: "experiment.complete", entity: "experiment_run", entityId: id, after: { attempts: count ?? 0, synced } });
    await bumpRoster(null);
    touch(id);
    return { ok: true, message: `"${run.name}" ended. Scans are no longer tagged.` };
  });
}

const planSchema = z.object({
  run_id: z.uuid(),
  card_uid: z.string().trim().toUpperCase().regex(/^[0-9A-F]{8,20}$/, "Pick a card (UID in hex)"),
  actual_person_id: z.uuid("Pick who taps the card"),
  note: z.string().trim().max(200).optional(),
});

/** "The next tap of this card is by someone else": filled by the first tap of the card that follows. */
export async function planSharedTap(input: unknown): Promise<ActionResult> {
  return act("planSharedTap", async (actor) => {
    const v = planSchema.parse(input);
    const admin = getAdminSupabase();
    const [{ data: run }, { data: card }, { data: person }] = await Promise.all([
      admin.from("experiment_runs").select("status").eq("id", v.run_id).maybeSingle(),
      admin.from("cards").select("profile_id, profiles(full_name)").eq("uid", v.card_uid).eq("active", true).maybeSingle(),
      admin.from("profiles").select("full_name").eq("id", v.actual_person_id).maybeSingle(),
    ]);
    if (!run || run.status !== "active") throw new ActionError("This experiment is not running, so no tap can be planned.");
    if (!card) throw new ActionError("No active card has that UID.");
    if (!person) throw new ActionError("That person no longer exists.");
    if (card.profile_id === v.actual_person_id) throw new ActionError("That is the owner's own card: a genuine tap needs no plan.");
    // link earlier taps of this card first, so the plan only takes a later one
    await syncRun(admin, v.run_id);
    const owner = (card.profiles as unknown as { full_name: string } | null)?.full_name ?? "the owner";
    const note = v.note || `${person.full_name} tapped ${owner}'s card`;
    const { data, error } = await admin
      .from("experiment_attempts")
      .insert({ run_id: v.run_id, card_uid: v.card_uid, card_owner_id: card.profile_id, actual_person_id: v.actual_person_id, is_shared: true, note })
      .select("id")
      .single();
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "experiment.plan", entity: "experiment_attempt", entityId: data.id, after: { run_id: v.run_id, card_uid: v.card_uid, actual_person_id: v.actual_person_id } });
    touch(v.run_id);
    return { ok: true, message: `Planned: the next tap of ${owner}'s card counts as ${person.full_name}'s.` };
  });
}

const markSchema = z.object({
  id: z.uuid(),
  shared: z.boolean(),
  actual_person_id: z.uuid().nullable().or(z.literal("").transform(() => null)),
  note: z.string().trim().max(200).transform((s) => s || null),
});

/** Correct an attempt after the fact (the admin noted the card and the time on paper). */
export async function markAttempt(input: unknown): Promise<ActionResult> {
  return act("markAttempt", async (actor) => {
    const v = markSchema.parse(input);
    const db = await getServerSupabase();
    const { data: before } = await db
      .from("experiment_attempts")
      .select("run_id, is_shared, actual_person_id, card_owner_id, method, note")
      .eq("id", v.id)
      .maybeSingle();
    if (!before) throw new ActionError("That attempt no longer exists.");
    if (before.method === "fingerprint") throw new ActionError("A fingerprint-only scan cannot be a borrowed card.");
    if (v.shared && !v.actual_person_id) throw new ActionError("Pick who actually tapped the card.");
    if (v.shared && v.actual_person_id === before.card_owner_id) throw new ActionError("That is the card owner. Pick the person who borrowed it.");
    const after = {
      is_shared: v.shared,
      actual_person_id: v.shared ? v.actual_person_id : before.card_owner_id,
      note: v.note,
    };
    const { error } = await db.from("experiment_attempts").update(after).eq("id", v.id);
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "experiment.mark", entity: "experiment_attempt", entityId: v.id, before, after });
    touch(before.run_id);
    return { ok: true, message: v.shared ? "Marked as a shared card." : "Marked as the owner's own tap." };
  });
}

/** Only a planned tap that never happened can be removed; real attempts stay on record. */
export async function deletePlannedTap(id: string): Promise<ActionResult> {
  return act("deletePlannedTap", async (actor) => {
    z.uuid().parse(id);
    const db = await getServerSupabase();
    const { data: before } = await db.from("experiment_attempts").select("run_id, card_uid, actual_person_id, scan_event_id").eq("id", id).maybeSingle();
    if (!before) throw new ActionError("That planned tap no longer exists.");
    if (before.scan_event_id) throw new ActionError("This tap already happened, so it stays on record. Mark it as the owner's own tap instead.");
    const { error } = await db.from("experiment_attempts").delete().eq("id", id).is("scan_event_id", null);
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "experiment.unplan", entity: "experiment_attempt", entityId: id, before });
    touch(before.run_id);
    return { ok: true, message: "Planned tap removed." };
  });
}
