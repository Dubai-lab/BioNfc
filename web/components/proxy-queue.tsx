import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel } from "@/components/stat";
import { LinkTabs, Tag } from "@/components/link-tabs";
import { LiveRefresh } from "@/components/live-refresh";
import { StaffReview } from "@/components/session/staff-review";
import { fmtDate, fmtTime } from "@/lib/time";

type Rec = {
  id: string; session_id: string; student_id: string;
  check_in_at: string | null; check_in_verification: string | null; check_out_at: string | null; check_out_verification: string | null;
  proxy_review: "pending" | "confirmed" | "cleared" | null; proxy_review_note: string | null; proxy_reviewed_at: string | null;
  students: { reg_number: string; profiles: { full_name: string } | null } | null;
  class_sessions: { session_date: string; scheduled_start: string; courses: { code: string; name: string } | null } | null;
  reviewer: { full_name: string } | null;
};
type Ev = {
  session_id: string; kind: string; reason: string | null; verify_reasons: string[] | null; received_at: string; device_time: string | null;
  duration_ms: number | null; profile_id: string | null; details: { expected_profile_id?: string | null; card_uid?: string | null } | null;
  profiles: { full_name: string } | null;
};

const REASON: Record<string, string> = { random: "random check", rapid_tap: "rapid tap", flagged_card: "flagged card", high_security: "high-security class", forced: "forced (simulator)" };
const VERIFY: Record<string, string> = { failed: "wrong finger", timeout: "no finger in time" };

/**
 * Suspected-proxy records with their evidence. Shared by the admin queue and the instructor's list:
 * `db` is the caller's RLS client, so an instructor only sees records of their own sessions.
 */
export async function ProxyQueue({ db, view, basePath, description, studentHref }: {
  db: SupabaseClient;
  view: "pending" | "reviewed";
  basePath: string;
  description: string;
  studentHref?: (id: string) => string;
}) {

  const base = () =>
    db.from("attendance_records")
      .select("id, session_id, student_id, check_in_at, check_in_verification, check_out_at, check_out_verification, proxy_review, proxy_review_note, proxy_reviewed_at, students(reg_number, profiles(full_name)), class_sessions(session_date, scheduled_start, courses(code, name)), reviewer:profiles!attendance_records_proxy_reviewed_by_fkey(full_name)")
      .eq("suspected_proxy", true);
  const [list, pendingCount] = await Promise.all([
    view === "pending" ? base().eq("proxy_review", "pending").order("created_at", { ascending: true }).limit(200) : base().in("proxy_review", ["confirmed", "cleared"]).order("proxy_reviewed_at", { ascending: false }).limit(100),
    db.from("attendance_records").select("id", { count: "exact", head: true }).eq("suspected_proxy", true).eq("proxy_review", "pending"),
  ]);
  if (list.error) throw new Error(list.error.message);
  const recs = (list.data ?? []) as unknown as Rec[];

  // The failed verifications behind each record: who the finger belonged to, why the check was asked for.
  const sessionIds = [...new Set(recs.map((r) => r.session_id))];
  const evRes = sessionIds.length
    ? await db.from("scan_events").select("session_id, kind, reason, verify_reasons, received_at, device_time, duration_ms, profile_id, details, profiles(full_name)").in("session_id", sessionIds).eq("result", "SUSPECTED_PROXY").order("received_at")
    : { data: [], error: null };
  if (evRes.error) throw new Error(evRes.error.message);
  const events = (evRes.data ?? []) as unknown as Ev[];
  const evidenceFor = (r: Rec) => events.filter((e) => e.session_id === r.session_id && (e.details?.expected_profile_id ?? null) === r.student_id);

  return (
    <>
      <LiveRefresh channel={`proxy:${basePath}`} sources={[{ table: "attendance_records" }]} />
      <PageHeader title="Proxy review" description={description} />
      <LinkTabs
        className="mb-5"
        tabs={[
          { href: basePath, label: <>Waiting <span className="nums text-muted-foreground">{pendingCount.count ?? 0}</span></>, active: view === "pending" },
          { href: `${basePath}?view=reviewed`, label: "Reviewed", active: view === "reviewed" },
        ]}
      />
      <Panel title={view === "pending" ? "Waiting for a decision" : "Latest decisions"}>
        {recs.length === 0 ? (
          <Empty>{view === "pending" ? "Nothing to review. Failed fingerprint checks appear here as soon as they happen." : "No decisions yet."}</Empty>
        ) : (
          <ul className="divide-y divide-border/70">
            {recs.map((r) => {
              const s = r.class_sessions;
              const name = r.students?.profiles?.full_name ?? "Unknown student";
              const when = s ? `${s.courses?.code ?? ""} ${s.courses?.name ?? ""} · ${fmtDate(s.session_date)}, ${fmtTime(s.scheduled_start)}` : "";
              const evidence = evidenceFor(r);
              const failed = [
                r.check_in_verification === "failed" || r.check_in_verification === "timeout" ? `check-in: ${VERIFY[r.check_in_verification]}` : null,
                r.check_out_verification === "failed" || r.check_out_verification === "timeout" ? `check-out: ${VERIFY[r.check_out_verification]}` : null,
              ].filter(Boolean);
              return (
                <li key={r.id} className="grid gap-3 px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      {studentHref ? <Link href={studentHref(r.student_id)} className="font-medium underline-offset-4 hover:underline">{name}</Link> : <span className="font-medium">{name}</span>}
                      <span className="font-mono text-xs text-muted-foreground">{r.students?.reg_number}</span>
                      {r.proxy_review === "confirmed" && <Tag tone="proxy">Proxy confirmed</Tag>}
                      {r.proxy_review === "cleared" && <Tag tone="ok">Cleared</Tag>}
                    </div>
                    <div className="text-sm text-muted-foreground"><Link href={`${basePath.replace(/\/(proxy|reviews)$/, "")}/sessions/${r.session_id}`} className="underline-offset-4 hover:underline">{when}</Link></div>
                    <div className="text-sm">
                      {failed.join(" · ") || "failed verification"}
                      {r.check_in_at && <span className="text-muted-foreground"> · in {fmtTime(r.check_in_at)}</span>}
                      {r.check_out_at && <span className="text-muted-foreground"> · out {fmtTime(r.check_out_at)}</span>}
                    </div>
                    {evidence.map((e, i) => (
                      <div key={i} className="border-l-2 border-proxy/40 pl-3 text-xs text-muted-foreground">
                        {fmtTime(e.device_time ?? e.received_at)}
                        {e.details?.card_uid && <> · card <span className="font-mono">{e.details.card_uid}</span></>}
                        {" · "}
                        {e.profile_id && e.profile_id !== r.student_id
                          ? <>finger matched <span className="font-medium text-foreground">{e.profiles?.full_name ?? "another person"}</span></>
                          : e.reason === "timeout" ? "no finger placed in time" : e.reason === "no_match" ? "finger not recognised" : e.reason === "sensor_error" ? "sensor error" : (e.reason ?? "not verified").replace(/_/g, " ")}
                        {e.verify_reasons?.length ? <> · asked because: {e.verify_reasons.map((x) => REASON[x] ?? x).join(", ")}</> : null}
                        {e.kind !== "verify" && " · synced from offline queue"}
                      </div>
                    ))}
                    {r.proxy_review_note && (
                      <p className="text-sm"><span className="text-muted-foreground">Note{r.reviewer ? ` by ${r.reviewer.full_name}` : ""}:</span> {r.proxy_review_note}</p>
                    )}
                  </div>
                  <div className="sm:pt-0.5">
                    <StaffReview recordId={r.id} student={name} when={when} current={r.proxy_review ?? "pending"} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}
