import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { computeFinalStatus } from "./engine";
import type { Attendance } from "./types";

export type ProxyDecision = "confirmed" | "cleared";

/**
 * Review of a suspected-proxy record (section 6.4 step 5), shared by the admin queue and the instructor portal.
 * `db` is the caller's RLS client, so an instructor can only touch records in their own sessions.
 * confirmed → counts as absent, the card flag stays · cleared → normal status, the card flag it caused is lifted.
 * Returns the profile id of the student, or an error sentence.
 */
export async function reviewProxyRecord(
  db: SupabaseClient,
  actorId: string,
  recordId: string,
  decision: ProxyDecision,
  note: string,
): Promise<{ ok: true; studentName: string } | { ok: false; error: string }> {
  const { data: r, error } = await db
    .from("attendance_records")
    .select("*, class_sessions(closed_at), students(profiles(full_name))")
    .eq("id", recordId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!r) return { ok: false, error: "That record no longer exists, or it is not one of yours." };
  if (!r.suspected_proxy) return { ok: false, error: "This record is not marked as a suspected proxy." };

  const a: Attendance = {
    sessionId: r.session_id, studentId: r.student_id,
    checkInAt: r.check_in_at ? new Date(r.check_in_at) : null, checkInStatus: r.check_in_status, checkInMethod: r.check_in_method, checkInVerification: r.check_in_verification,
    checkOutAt: r.check_out_at ? new Date(r.check_out_at) : null, checkOutMethod: r.check_out_method, checkOutVerification: r.check_out_verification,
    suspectedProxy: true, proxyReview: decision, finalStatus: null,
  };
  const closed = !!(r.class_sessions as { closed_at: string | null } | null)?.closed_at;
  const after = {
    proxy_review: decision,
    proxy_review_note: note,
    proxy_reviewed_by: actorId,
    proxy_reviewed_at: new Date().toISOString(),
    final_status: closed ? computeFinalStatus(a) : null,
  };
  const { data: updated, error: uErr } = await db.from("attendance_records").update(after).eq("id", recordId).select("id");
  if (uErr) throw new Error(uErr.message);
  if (!updated?.length) return { ok: false, error: "You can't review this record." };

  // Card flags are server-managed (devices get them in /config), so they go through the admin client.
  const admin = getAdminSupabase();
  if (decision === "cleared") {
    const { error: fErr } = await admin.from("card_flags").update({ remaining_sessions: 0 }).eq("source_record_id", recordId).gt("remaining_sessions", 0);
    if (fErr) throw new Error(fErr.message);
  }
  const { error: bErr } = await admin.rpc("bump_roster", { p_device: null });
  if (bErr) console.error("[review] bump roster", bErr.message);

  await writeAudit({
    actorId, action: `proxy.${decision === "confirmed" ? "confirm" : "clear"}`, entity: "attendance_record", entityId: recordId,
    before: { proxy_review: r.proxy_review, proxy_review_note: r.proxy_review_note, final_status: r.final_status },
    after: { proxy_review: decision, proxy_review_note: note, final_status: after.final_status },
  });
  const name = (r.students as { profiles: { full_name: string } | null } | null)?.profiles?.full_name ?? "the student";
  return { ok: true, studentName: name };
}
