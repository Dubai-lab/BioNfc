import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatInTimeZone } from "date-fns-tz";
import type { AlertEffect, Attendance, Effect, Session } from "@/lib/attendance/types";
import { TZ } from "@/lib/time";

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

async function ok(label: string, p: PromiseLike<{ error: { message: string } | null }>) {
  const { error } = await p;
  if (error) throw new Error(`${label}: ${error.message}`);
}

function sessionPatchToRow(patch: Partial<Session>, actorId: string | null) {
  const row: Record<string, unknown> = {};
  if ("checkoutFrom" in patch) row.checkout_from = iso(patch.checkoutFrom);
  if ("highSecurity" in patch) row.high_security = patch.highSecurity;
  if ("flags" in patch) row.flags = patch.flags;
  if ("closedAt" in patch) {
    row.closed_at = iso(patch.closedAt);
    row.status = patch.closedAt ? "closed" : "open";
  }
  if ("closedBy" in patch) {
    row.closed_by = patch.closedBy;
    row.closed_by_profile = patch.closedBy === "system" ? null : actorId;
  }
  return row;
}

function attendanceRow(a: Attendance) {
  return {
    session_id: a.sessionId, student_id: a.studentId,
    check_in_at: iso(a.checkInAt), check_in_status: a.checkInStatus, check_in_method: a.checkInMethod, check_in_verification: a.checkInVerification,
    check_out_at: iso(a.checkOutAt), check_out_method: a.checkOutMethod, check_out_verification: a.checkOutVerification,
    suspected_proxy: a.suspectedProxy, proxy_review: a.proxyReview, final_status: a.finalStatus,
  };
}

export interface PersistCtx {
  deviceId: string;
  roomId: string | null;
  actorId: string | null;
  /** The scan_events row that caused these effects (linked to pending verifications). */
  scanEventId?: string | null;
  /** Merged into the audit entries of session changes, e.g. { via: "web" } for actions taken on the website. */
  auditExtra?: Record<string, unknown>;
}

/**
 * Writes the engine's effects to Postgres. Returns the alerts that were newly stored so the
 * caller can send emails after responding.
 *
 * Session writes (open / update) are barriers: everything before them is finished first, and
 * everything after can rely on the session row. Between barriers the other writes run in
 * parallel "lanes"; writes to the same table stay in order within their lane. This keeps a
 * suspected-proxy verification at ~3 database round trips instead of ~7.
 */
export async function persistEffects(db: SupabaseClient, ctx: PersistCtx, effects: Effect[]): Promise<AlertEffect[]> {
  const stored: AlertEffect[] = [];
  const attendance = new Map<string, Attendance>(); // last state per (session, student) wins
  const audits: Record<string, unknown>[] = []; // written in one insert at the end
  const lanes = new Map<string, Promise<void>>();

  const enqueue = (lane: string, task: () => Promise<void>) => {
    const p = (lanes.get(lane) ?? Promise.resolve()).then(task);
    p.catch(() => undefined); // reported when drained; avoids an unhandled-rejection warning meanwhile
    lanes.set(lane, p);
  };
  const drain = async () => {
    const all = [...lanes.values()];
    lanes.clear();
    await Promise.all(all);
  };

  for (const [i, e] of effects.entries()) {
    switch (e.type) {
      case "session_open": {
        await drain();
        const s = e.session;
        await ok("open session", db.from("class_sessions").insert({
          id: s.id, course_id: s.courseId, timetable_slot_id: s.slotId, room_id: ctx.roomId, device_id: ctx.deviceId,
          session_date: formatInTimeZone(s.scheduledStart, TZ, "yyyy-MM-dd"),
          scheduled_start: iso(s.scheduledStart), scheduled_end: iso(s.scheduledEnd),
          opened_at: iso(s.openedAt), opened_by: s.openedBy, high_security: s.highSecurity, flags: s.flags, status: "open",
        }));
        audits.push({ actor_id: s.openedBy, action: "session.open", entity: "class_session", entity_id: s.id, after: { opened_at: iso(s.openedAt), device_id: ctx.deviceId } });
        break;
      }
      case "session_update": {
        await drain();
        await flushAttendance(db, attendance); // attendance may reference the session's new state
        await ok("update session", db.from("class_sessions").update(sessionPatchToRow(e.patch, ctx.actorId)).eq("id", e.sessionId));
        const action = e.patch.closedAt ? (e.patch.closedBy === "system" ? "session.auto_close" : "session.close")
          : "checkoutFrom" in e.patch ? "session.set_checkout" : "highSecurity" in e.patch ? "session.high_security" : "session.update";
        audits.push({
          actor_id: e.patch.closedBy === "system" ? null : ctx.actorId, action, entity: "class_session", entity_id: e.sessionId,
          after: { ...JSON.parse(JSON.stringify(e.patch)), ...ctx.auditExtra },
        });
        break;
      }
      case "attendance_upsert":
        attendance.set(`${e.record.sessionId}/${e.record.studentId}`, e.record);
        break;
      case "pending_create": {
        const p = e.pending;
        enqueue("pending", () => ok("pending", db.from("pending_verifications").insert({
          id: p.id, token: p.token, device_id: ctx.deviceId, session_id: p.sessionId, card_uid: p.cardUid, expected_profile_id: p.studentId,
          scan_kind: p.kind, scan_at: iso(p.scanAt), check_in_status: p.checkInStatus, reasons: p.reasons,
          scan_event_id: ctx.scanEventId ?? null, expires_at: iso(p.expiresAt),
        })));
        break;
      }
      case "pending_resolve":
        enqueue("pending", () => ok("resolve pending", db.from("pending_verifications").update({ resolved: true, resolved_at: new Date().toISOString(), outcome: e.outcome }).eq("id", e.pendingId)));
        break;
      case "card_flag_set":
        enqueue("flags", async () => {
          await ok("clear flag", db.from("card_flags").update({ remaining_sessions: 0 }).eq("card_uid", e.flag.cardUid).gt("remaining_sessions", 0));
          await ok("set flag", db.from("card_flags").insert({ card_uid: e.flag.cardUid, profile_id: e.flag.studentId || null, reason: "suspected_proxy", remaining_sessions: e.flag.remainingSessions }));
        });
        break;
      case "card_flag_consume":
        enqueue("flags", async () => {
          const { data, error } = await db.from("card_flags").select("id, remaining_sessions").eq("card_uid", e.cardUid).gt("remaining_sessions", 0).order("created_at", { ascending: false }).limit(1);
          if (error) throw new Error(`consume flag: ${error.message}`);
          if (data?.[0]) await ok("consume flag", db.from("card_flags").update({ remaining_sessions: data[0].remaining_sessions - 1 }).eq("id", data[0].id));
        });
        break;
      case "recent_tap":
        break; // derived from scan_events
      case "alert":
        enqueue(`alert:${i}`, async () => {
          if (await storeAlert(db, e.alert)) stored.push(e.alert);
        });
        break;
    }
  }
  await drain();
  await Promise.all([
    flushAttendance(db, attendance),
    audits.length ? ok("audit", db.from("audit_log").insert(audits)) : Promise.resolve(),
  ]);
  return stored;
}

async function flushAttendance(db: SupabaseClient, pending: Map<string, Attendance>) {
  if (pending.size === 0) return;
  const rows = [...pending.values()].map(attendanceRow);
  pending.clear();
  await ok("attendance", db.from("attendance_records").upsert(rows, { onConflict: "session_id,student_id" }));
}

/** One row per recipient; skipped if an alert with the same dedupe key already exists. */
async function storeAlert(db: SupabaseClient, a: AlertEffect): Promise<boolean> {
  const { count, error } = await db.from("alerts").select("id", { count: "exact", head: true }).eq("dedupe_key", a.dedupeKey);
  if (error) throw new Error(`alert dedupe: ${error.message}`);
  if ((count ?? 0) > 0) return false;
  // recipient_id null = all admins. With no instructor on the course, the admins get it.
  const instructor = a.instructorId ? [a.instructorId] : [];
  const recipients: (string | null)[] =
    a.recipients === "admin" ? [null] : a.recipients === "instructor" ? (instructor.length ? instructor : [null]) : [null, ...instructor];
  const rows = recipients.map((recipient_id) => ({
      type: a.type, session_id: a.sessionId, course_id: a.courseId, subject_profile_id: a.subjectId, recipient_id,
      message: a.message, dedupe_key: a.dedupeKey,
    }));
  if (rows.length === 0) return false;
  await ok("alert", db.from("alerts").insert(rows));
  return true;
}
