import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Panel, Stat } from "@/components/stat";
import { StatusBadge, SessionBadge } from "@/components/status-badge";
import { Tag } from "@/components/link-tabs";
import { LiveRefresh } from "@/components/live-refresh";
import { fmtDate, fmtTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { SessionData, SessionRecord, SessionStudent } from "@/lib/queries/session";
import { SessionControls } from "./session-controls";
import { OverrideDialog } from "./override-dialog";
import { StaffReview } from "./staff-review";

const METHOD = (method: SessionRecord["check_in_method"], v: SessionRecord["check_in_verification"]) => {
  if (method === "fingerprint") return "finger";
  if (v === "passed") return "card + finger";
  if (v === "failed") return "card, wrong finger";
  if (v === "timeout") return "card, no finger";
  return "card";
};

const RESULT: Record<string, string> = {
  SESSION_OPENED: "opened the class", SESSION_CLOSED: "closed the class", CHECKED_IN: "checked in", CHECKED_OUT: "checked out",
  VERIFY_REQUIRED: "asked for a fingerprint", VERIFIED: "verified", SUSPECTED_PROXY: "failed the fingerprint check",
  REJECTED: "refused", ALREADY_DONE: "already done", UNKNOWN_CREDENTIAL: "unknown card or finger", ACTION_DONE: "changed a setting",
  NEED_COURSE_CODE: "asked for the course code",
};

function LiveTag({ s }: { s: SessionStudent }) {
  switch (s.live) {
    case "in_on_time": return <Tag tone="ok">In, on time</Tag>;
    case "in_late": return <Tag tone="late">In, late</Tag>;
    case "checked_out": return <Tag tone={s.record?.check_in_status === "late" ? "late" : "ok"}>Checked out</Tag>;
    case "suspected": return <Tag tone="proxy">Suspected proxy</Tag>;
    default: return <Tag>Not here</Tag>;
  }
}

export function SessionView({ data: d, backHref, backLabel, studentHref }: {
  data: SessionData;
  backHref: string;
  backLabel: string;
  /** Admins can open a student's page; instructors have none. */
  studentHref?: (id: string) => string;
}) {
  const open = !!d.openedAt && !d.closedAt;
  const label = `${d.code} ${d.name}`;
  const when = `${fmtDate(d.date)}, ${fmtTime(d.scheduledStart)}`;
  const notCheckedOut = d.students.filter((s) => s.live === "in_on_time" || s.live === "in_late").length;
  const c = d.counts;

  return (
    <>
      <LiveRefresh
        channel={`session:${d.id}`}
        sources={[
          { table: "attendance_records", filter: `session_id=eq.${d.id}` },
          { table: "class_sessions", filter: `id=eq.${d.id}` },
          { table: "scan_events", filter: `session_id=eq.${d.id}` },
        ]}
      />
      <PageHeader
        title={label}
        description={
          <>
            <Link href={backHref} className="underline-offset-4 hover:underline">{backLabel}</Link>
            {" · "}{fmtDate(d.date)} · {fmtTime(d.scheduledStart)}–{fmtTime(d.scheduledEnd)}{d.room ? ` · ${d.room}` : ""}{d.instructor ? ` · ${d.instructor}` : ""}
          </>
        }
        actions={
          open ? <SessionBadge state="open">Open since {fmtTime(d.openedAt!)}</SessionBadge>
            : d.closedAt ? <SessionBadge state="closed">Closed {fmtTime(d.closedAt)}{d.closedBy === "system" ? " (auto)" : d.closedBy === "admin" ? " by admin" : ""}</SessionBadge>
            : <SessionBadge state="not_started">Not opened</SessionBadge>
        }
      />

      <div className="grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="On time" value={c.onTime} tone={c.onTime ? "ok" : undefined} note={`of ${c.expected} student${c.expected === 1 ? "" : "s"}`} />
        <Stat label="Late" value={c.late} tone={c.late ? "late" : undefined} note={`after ${fmtTime(d.windows.onTimeUntil)}`} />
        <Stat label={open ? "Not here yet" : "Absent"} value={c.missing} note={open ? `check-in closes ${fmtTime(d.windows.checkinUntil)}` : undefined} />
        <Stat label="Suspected proxy" value={c.suspected} tone={c.suspected ? "proxy" : undefined} note="failed fingerprint check" />
        <Stat label="Checked out" value={c.checkedOut} note={`from ${fmtTime(d.windows.checkoutFrom)}`} />
      </div>

      {(d.flags.early_end || d.flags.auto_closed || d.highSecurity || d.flags.instructor_late) && (
        <div className="mt-6 flex flex-wrap gap-2 text-sm">
          {d.highSecurity && <Tag tone="late">{open ? "High security: every tap needs a fingerprint" : "High-security class"}</Tag>}
          {d.flags.instructor_late && <Tag tone="late">Opened {d.flags.late_by_min} min late</Tag>}
          {d.flags.early_end && <Tag tone="proxy">Ended early: {d.flags.teaching_pct}% of scheduled time</Tag>}
          {d.flags.auto_closed && <Tag>Closed automatically at the scheduled end</Tag>}
        </div>
      )}

      <div className="mt-8 grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Panel title={`Students (${d.students.length})`}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2 font-normal">Student</th>
                  <th className="px-4 py-2 font-normal">In</th>
                  <th className="px-4 py-2 font-normal">Out</th>
                  <th className="px-4 py-2 font-normal">{d.closedAt ? "Final" : "Now"}</th>
                  <th className="relative px-4 py-2 font-normal"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {d.students.map((s) => {
                  const r = s.record;
                  return (
                    <tr key={s.studentId} className={cn("border-t border-border/70 align-top", s.live === "suspected" && "bg-proxy/[0.03]")}>
                      <td className="px-4 py-2.5">
                        {studentHref ? <Link href={studentHref(s.studentId)} className="font-medium underline-offset-4 hover:underline">{s.name}</Link> : <span className="font-medium">{s.name}</span>}
                        <div className="font-mono text-xs text-muted-foreground">{s.regNumber}{!s.enrolled && " · not enrolled"}</div>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        {r?.check_in_at ? (
                          <>
                            <span className="font-mono text-xs nums">{fmtTime(r.check_in_at)}</span>
                            <div className="text-xs text-muted-foreground">{METHOD(r.check_in_method, r.check_in_verification)}</div>
                          </>
                        ) : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        {r?.check_out_at ? (
                          <>
                            <span className="font-mono text-xs nums">{fmtTime(r.check_out_at)}</span>
                            <div className="text-xs text-muted-foreground">{METHOD(r.check_out_method, r.check_out_verification)}</div>
                          </>
                        ) : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {d.closedAt && s.final ? <StatusBadge status={s.final} /> : <LiveTag s={s} />}
                          {r?.override_status && <span className="text-xs text-muted-foreground" title={r.override_reason ?? undefined}>adjusted</span>}
                          {r?.suspected_proxy && r.proxy_review === "pending" && <span className="text-xs text-proxy">review needed</span>}
                          {r?.suspected_proxy && r.proxy_review === "cleared" && <span className="text-xs text-muted-foreground">proxy cleared</span>}
                        </div>
                        {r?.override_reason && <p className="mt-1 max-w-56 text-xs text-muted-foreground">“{r.override_reason}”</p>}
                      </td>
                      <td className="px-4 py-1.5 text-right whitespace-nowrap">
                        {r?.suspected_proxy && <StaffReview recordId={r.id} student={s.name} when={`${label} · ${when}`} current={r.proxy_review ?? "pending"} />}
                        {d.closedAt && r && (
                          <OverrideDialog
                            recordId={r.id}
                            student={s.name}
                            recorded={r.final_status ? r.final_status.replace("_", " ") : "no status"}
                            current={r.override_status}
                            currentReason={r.override_reason}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>

        <div className="grid content-start gap-6">
          {open && (
            <Panel title="Class controls">
              <SessionControls
                sessionId={d.id}
                label={label}
                checkoutFrom={fmtTime(d.checkoutFrom ?? d.scheduledEnd)}
                minTime={fmtTime(d.openedAt!)}
                maxTime={fmtTime(d.scheduledEnd)}
                highSecurity={d.highSecurity}
                missing={c.missing}
                notCheckedOut={notCheckedOut}
              />
            </Panel>
          )}
          {d.closedAt && (
            <Panel title="Summary">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-4 py-3.5 text-sm">
                <dt className="text-muted-foreground">Opened</dt><dd className="nums">{d.openedAt ? fmtTime(d.openedAt) : "—"}</dd>
                <dt className="text-muted-foreground">Closed</dt><dd className="nums">{fmtTime(d.closedAt)} {d.closedBy === "system" ? "(automatic)" : d.closedBy === "admin" ? "(admin)" : ""}</dd>
                <dt className="text-muted-foreground">Taught</dt><dd className="nums">{d.flags.teaching_pct ?? "—"}% of scheduled time</dd>
                <dt className="text-muted-foreground">Attended</dt>
                <dd className="nums">{d.students.filter((s) => s.final === "present" || s.final === "late").length} of {c.expected}</dd>
              </dl>
              <p className="border-t border-border/70 px-4 py-3 text-xs text-muted-foreground">Use “Adjust” on a student to correct a status, with a reason.</p>
            </Panel>
          )}
          <Panel title="Reader activity">
            {d.scans.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">Nothing yet.</p>
            ) : (
              <ul className="max-h-[28rem] divide-y divide-border/70 overflow-y-auto">
                {d.scans.map((x) => (
                  <li key={x.id} className="flex gap-3 px-4 py-2 text-sm">
                    <span className="w-11 shrink-0 font-mono text-xs text-muted-foreground nums">{fmtTime(x.at)}</span>
                    <span className={cn("min-w-0", x.result === "SUSPECTED_PROXY" && "text-proxy", x.result === "REJECTED" && "text-muted-foreground")}>
                      <span className="font-medium">{x.name ?? `Unknown ${x.credential ?? ""}`.trim()}</span> {RESULT[x.result] ?? x.result.toLowerCase()}
                      {x.reason && <span className="text-xs text-muted-foreground"> ({x.reason.replace(/_/g, " ")})</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
