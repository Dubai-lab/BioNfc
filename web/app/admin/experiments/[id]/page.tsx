import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/app-shell";
import { LiveRefresh } from "@/components/live-refresh";
import { ReportTableView } from "@/components/report-table";
import { Empty, Panel, Stat } from "@/components/stat";
import { SessionBadge } from "@/components/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { requireRole } from "@/lib/auth";
import { experimentReport, getRunData, METHOD_LABEL, outcomeText, pct1, secs, VERIFICATION_LABEL } from "@/lib/experiments/data";
import { attemptState } from "@/lib/experiments/stats";
import { syncRun } from "@/lib/experiments/sync";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { getServerSupabase } from "@/lib/supabase/server";
import { fmtDateTime, fmtTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { CurveChart } from "../_components/curve-chart";
import { EndRunButton, MarkAttempt, PlanSharedTap, RemovePlanned, type Volunteer } from "../_components/run-controls";

export const metadata: Metadata = { title: "Experiment" };

const OUTCOME_TONE: Record<string, string> = {
  Detected: "text-ok border-ok/30 bg-ok/8",
  "Not detected": "text-proxy border-proxy/35 bg-proxy/8",
  "False alarm": "text-late border-late/30 bg-late/8",
};

export default async function ExperimentPage({ params }: PageProps<"/admin/experiments/[id]">) {
  await requireRole("admin");
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await getServerSupabase();

  const { data: status } = await db.from("experiment_runs").select("status").eq("id", id).maybeSingle();
  if (!status) notFound();
  if (status.status === "active") await syncRun(getAdminSupabase(), id);

  const [data, { data: students }] = await Promise.all([
    getRunData(db, id),
    db.from("profiles").select("id, full_name, role, cards(uid, active)").eq("active", true).order("role", { ascending: false }).order("full_name"),
  ]);
  if (!data) notFound();
  const { run, attempts, results: r } = data;
  const active = run.status === "active";
  const report = experimentReport(data);
  const [curveTable, cardsTable, timeTable] = report.tables;

  // volunteers are normally students; staff are listed too (after them) so a small demo can still play it
  type PersonRow = { id: string; full_name: string; role: string; cards: { uid: string; active: boolean }[] | null };
  const people: Volunteer[] = ((students ?? []) as PersonRow[]).map((s) => ({
    id: s.id, name: s.role === "student" ? s.full_name : `${s.full_name} (${s.role})`, card: s.cards?.find((c) => c.active)?.uid ?? null,
  }));
  const timing = Object.fromEntries(r.timing.map((t) => [t.method, t]));

  return (
    <>
      {active && <LiveRefresh channel={`experiment-${id}`} sources={[{ table: "scan_events", filter: `experiment_run_id=eq.${id}` }]} />}
      <PageHeader
        title={run.name}
        description={
          <>
            {active ? <SessionBadge state="open">Running</SessionBadge> : <SessionBadge state="closed">Completed</SessionBadge>}{" "}
            {run.verify_rate_pct}% random verification · {run.session ? `${run.session.course}, ${run.session.date}` : "every class"} ·{" "}
            {fmtDateTime(run.started_at)}{run.ended_at ? ` to ${fmtTime(run.ended_at)}` : ""}
          </>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <a href={`/api/export/experiment/${id}?format=csv`} className={buttonVariants({ variant: "outline" })}>CSV</a>
            <a href={`/api/export/experiment/${id}?format=pdf`} className={buttonVariants({ variant: "outline" })}>PDF</a>
            {active && <EndRunButton id={id} name={run.name} />}
          </div>
        }
      />
      <p className="-mt-4 mb-6 text-sm">
        <Link href="/admin/experiments" className="text-muted-foreground underline underline-offset-4 hover:text-foreground">All experiments</Link>
        {run.notes && <span className="text-muted-foreground"> · {run.notes}</span>}
      </p>

      <div className="grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-4">
        <Stat label="Shared-card attempts" value={r.shared.attempts} note={r.counts.planned ? `${r.counts.planned} planned, not tapped yet` : undefined} />
        <Stat
          label="Detected"
          value={<>{r.shared.detected}<span className="ml-2 text-xl text-muted-foreground">{pct1(r.shared.rate)}</span></>}
          note={r.shared.ci ? `95% CI ${pct1(r.shared.ci.low)} to ${pct1(r.shared.ci.high)}, expected ${run.verify_rate_pct}%` : `expected ${run.verify_rate_pct}%`}
          tone="ok"
        />
        <Stat label="Not detected" value={r.shared.notDetected} tone={r.shared.notDetected ? "proxy" : undefined} />
        <Stat label="Cards caught at least once" value={`${r.cardsCaught} of ${r.cards.length}`} note={`expected ${r.expectedCardsCaught.toFixed(1)}`} />
        <Stat label="Verification rate applied" value={pct1(r.appliedRate)} note={`of ${r.cardTaps} card taps`} />
        <Stat
          label="False alarms"
          value={r.genuine.falseAlarms}
          note={`of ${r.genuine.verified} genuine verifications (${pct1(r.genuine.falseAlarmRate)})`}
          tone={r.genuine.falseAlarms ? "late" : undefined}
        />
        <Stat label="Seconds per student, card" value={secs(timing.card.avgSeconds)} note={`card + finger ${secs(timing.card_fingerprint.avgSeconds)}`} />
        <Stat label="Seconds, fingerprint only" value={secs(timing.fingerprint.avgSeconds)} note={`${timing.fingerprint.timed} timed`} />
      </div>

      <div className="mt-8 grid grid-cols-1 gap-6">
        {active && (
          <Panel title="Plan a borrowed-card tap">
            <p className="px-4 pt-4 text-sm text-muted-foreground">
              Before the volunteer taps, record whose card it is and who taps it. The next tap of that card is counted as shared.
              Or use <Link href="/dev/simulator" className="underline underline-offset-4">the simulator</Link>, which plans it for you.
            </p>
            <PlanSharedTap runId={id} people={people} />
          </Panel>
        )}

        <Panel title="Chance a shared card is caught" action={<a href={`/api/export/experiment/${id}?format=csv&table=curve`} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">Curve as CSV</a>}>
          <div className="p-4">
            <CurveChart curve={r.curve} p={r.p} measuredRate={r.shared.rate} />
            {r.shared.rate === null && <p className="mt-2 text-xs text-muted-foreground">The measured line appears after the first shared-card attempt.</p>}
          </div>
        </Panel>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <ReportTableView t={curveTable} />
          <div className="grid content-start gap-6">
            <ReportTableView t={cardsTable} empty="No shared cards yet." />
            <ReportTableView t={timeTable} />
          </div>
        </div>

        <Panel title="Attempts" action={<span className="text-xs text-muted-foreground nums">{r.counts.done} done{r.counts.waiting ? `, ${r.counts.waiting} waiting for a finger` : ""}</span>}>
          {attempts.length === 0 ? (
            <Empty>{active ? "No scans yet. Tap cards on the device (or the simulator); each student scan appears here." : "This run has no attempts."}</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-normal">Time</th>
                    <th className="px-2 py-2 font-normal">Card</th>
                    <th className="px-2 py-2 font-normal">Tapped by</th>
                    <th className="px-2 py-2 font-normal">Method</th>
                    <th className="px-2 py-2 font-normal">Fingerprint</th>
                    <th className="px-2 py-2 text-right font-normal">Seconds</th>
                    <th className="px-2 py-2 font-normal">Outcome</th>
                    <th className="relative px-4 py-2"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {[...attempts].reverse().map((a) => {
                    const state = attemptState(a);
                    const outcome = outcomeText(a);
                    return (
                      <tr key={a.id} className={cn("border-t border-border/70", state === "planned" && "bg-muted/40")}>
                        <td className="px-4 py-2.5 font-mono text-xs nums whitespace-nowrap">{state === "planned" ? "—" : fmtTime(a.attemptedAt)}</td>
                        <td className="px-2 py-2.5">
                          <div className="font-mono text-xs nums">{a.cardUid}</div>
                          <div className="text-xs text-muted-foreground">{a.ownerName ?? "—"}</div>
                        </td>
                        <td className="px-2 py-2.5">
                          {a.isShared ? <span className="font-medium">{a.actualName ?? "someone else"}</span> : <span className="text-muted-foreground">owner</span>}
                          {a.note && <div className="max-w-56 truncate text-xs text-muted-foreground" title={a.note}>{a.note}</div>}
                        </td>
                        <td className="px-2 py-2.5 whitespace-nowrap">{a.method ? METHOD_LABEL[a.method] : "—"}</td>
                        <td className="px-2 py-2.5 whitespace-nowrap">{a.verification ? VERIFICATION_LABEL[a.verification] : "—"}</td>
                        <td className="px-2 py-2.5 text-right font-mono text-xs nums">{a.durationMs === null ? "—" : (a.durationMs / 1000).toFixed(1)}</td>
                        <td className="px-2 py-2.5">
                          <span className={cn("inline-flex rounded-[4px] border px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", OUTCOME_TONE[outcome] ?? "border-border text-muted-foreground")}>
                            {outcome}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {state === "planned" ? (
                            active && <RemovePlanned id={a.id} />
                          ) : a.method !== "fingerprint" ? (
                            <MarkAttempt id={a.id} shared={a.isShared} ownerId={a.ownerId} people={people} note={a.note} />
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
      <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-muted-foreground">{report.notes!.map((n) => <li key={n}>{n}</li>)}</ul>
    </>
  );
}
