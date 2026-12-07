import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionError } from "@/lib/admin/action";
import { writeAudit } from "@/lib/audit";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { loadWorld } from "@/lib/device/world";
import { persistEffects } from "@/lib/device/persist";
import { fmtTime } from "@/lib/time";
import { closeSession, processInstructorAction } from "./engine";
import { STATUS_LABEL } from "./status";
import type { FinalStatus, Person, Session, World } from "./types";

/**
 * Session controls from the website (section 9): the instructor's fallback when the reader is down,
 * and the admin's. They go through the same rules engine and the same persistence as the device's
 * "*" menu, so a class closed here gets exactly the same final statuses, flags and alerts.
 */

export interface SessionActor {
  id: string;
  role: "admin" | "instructor" | "student";
  full_name: string;
}

const NIL = "00000000-0000-0000-0000-000000000000";

type Ctx = { world: World; session: Session; deviceId: string | null; roomId: string | null; person: Person };

/** Loads the classroom around one open session and checks the actor may control it. */
async function openSessionCtx(sessionId: string, actor: SessionActor, now: Date): Promise<Ctx> {
  if (actor.role === "student") throw new ActionError("You are not allowed to do this.");
  const admin = getAdminSupabase();
  const { data: row, error } = await admin
    .from("class_sessions")
    .select("id, room_id, device_id, closed_at, courses(instructor_id)")
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new ActionError("That class session no longer exists.");
  const instructorId = (row.courses as unknown as { instructor_id: string | null } | null)?.instructor_id;
  if (actor.role !== "admin" && instructorId !== actor.id) throw new ActionError("Only this course's instructor or an admin can change this class.");
  if (row.closed_at) throw new ActionError("This class is already closed.");

  const world = await loadWorld(admin, { id: row.device_id ?? NIL, roomId: row.room_id }, now);
  const session = world.sessions.find((s) => s.id === sessionId);
  if (!session) throw new ActionError("This class is not open.");
  return {
    // only this session, so the engine's "which open class is yours" step can't pick another one
    world: { ...world, sessions: [session] },
    session,
    deviceId: row.device_id,
    roomId: row.room_id,
    person: { id: actor.id, role: actor.role, fullName: actor.full_name, active: true, cardUid: null },
  };
}

async function persist(ctx: Ctx, actor: SessionActor, effects: Parameters<typeof persistEffects>[2]) {
  const admin = getAdminSupabase();
  await persistEffects(admin, { deviceId: ctx.deviceId ?? NIL, roomId: ctx.roomId, actorId: actor.id, auditExtra: { via: "web" } }, effects);
  // the reader re-downloads /config (sessions, high-security) so its offline copy stays right
  if (ctx.deviceId) {
    const { error } = await admin.rpc("bump_roster", { p_device: ctx.deviceId });
    if (error) console.error("[session-actions] bump roster", error.message);
  }
}

export async function closeSessionFromWeb(sessionId: string, actor: SessionActor, now = new Date()) {
  const ctx = await openSessionCtx(sessionId, actor, now);
  const outcome = closeSession(ctx.world, ctx.session, now, actor.role === "admin" ? "admin" : "instructor", actor.id);
  await persist(ctx, actor, outcome.effects);
  const flags = (outcome.effects.find((e) => e.type === "session_update") as { patch: { flags?: { teaching_pct?: number; early_end?: boolean } } } | undefined)?.patch.flags;
  return {
    message: `${ctx.session.courseCode} ${ctx.session.courseName} closed at ${fmtTime(now)}.` +
      (flags?.early_end ? ` It ran ${flags.teaching_pct}% of the scheduled time, so the admin is notified.` : ""),
  };
}

/** value "HH:MM" (Kigali) on the class's own day. */
export async function setCheckoutFromWeb(sessionId: string, value: string, actor: SessionActor, now = new Date()) {
  const ctx = await openSessionCtx(sessionId, actor, now);
  const outcome = processInstructorAction(ctx.world, { at: now, person: ctx.person, action: "set_checkout", value });
  if (outcome.result !== "ACTION_DONE") {
    throw new ActionError(`Check-out must start after the class opened (${fmtTime(ctx.session.openedAt)}) and no later than its scheduled end (${fmtTime(ctx.session.scheduledEnd)}).`);
  }
  await persist(ctx, actor, outcome.effects);
  return { message: `Students can check out from ${value}.` };
}

export async function setHighSecurityFromWeb(sessionId: string, on: boolean, actor: SessionActor, now = new Date()) {
  const ctx = await openSessionCtx(sessionId, actor, now);
  if (ctx.session.highSecurity === on) return { message: on ? "High security is already on." : "High security is already off." };
  const outcome = processInstructorAction(ctx.world, { at: now, person: ctx.person, action: "high_security" });
  if (outcome.result !== "ACTION_DONE") throw new ActionError("Could not change high security. Reload the page and try again.");
  await persist(ctx, actor, outcome.effects);
  return { message: on ? "High security on: every card tap now needs a fingerprint." : "High security off: normal random checks." };
}

/**
 * Manual override of a closed session's final status (section 6.5), or `status: null` to remove it.
 * `db` is the caller's RLS client: instructors can only reach records of their own sessions.
 */
export async function overrideAttendance(
  db: SupabaseClient, actor: SessionActor, recordId: string, status: FinalStatus | null, reason: string,
): Promise<{ message: string }> {
  const { data: r, error } = await db
    .from("attendance_records")
    .select("id, final_status, override_status, override_reason, class_sessions(closed_at), students(profiles(full_name))")
    .eq("id", recordId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!r) throw new ActionError("That record no longer exists, or it is not one of yours.");
  if (!(r.class_sessions as unknown as { closed_at: string | null } | null)?.closed_at) {
    throw new ActionError("Attendance can be adjusted once the class is closed.");
  }
  const name = (r.students as unknown as { profiles: { full_name: string } | null } | null)?.profiles?.full_name ?? "the student";
  const patch = status
    ? { override_status: status, override_reason: reason, overridden_by: actor.id, overridden_at: new Date().toISOString() }
    : { override_status: null, override_reason: null, overridden_by: null, overridden_at: null };
  const { data: updated, error: uErr } = await db.from("attendance_records").update(patch).eq("id", recordId).select("id");
  if (uErr) throw new Error(uErr.message);
  if (!updated?.length) throw new ActionError("You can't change this record.");
  await writeAudit({
    actorId: actor.id, action: status ? "attendance.override" : "attendance.override_removed", entity: "attendance_record", entityId: recordId,
    before: { final_status: r.final_status, override_status: r.override_status, override_reason: r.override_reason },
    after: status ? { override_status: status, override_reason: reason } : { override_status: null, reason },
  });
  return {
    message: status ? `${name} is now marked ${STATUS_LABEL[status].toLowerCase()}.` : `Adjustment removed: ${name} is back to ${r.final_status ? STATUS_LABEL[r.final_status as FinalStatus].toLowerCase() : "the recorded status"}.`,
  };
}
