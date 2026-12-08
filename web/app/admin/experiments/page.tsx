import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel } from "@/components/stat";
import { SessionBadge } from "@/components/status-badge";
import { requireRole } from "@/lib/auth";
import { RUN_SELECT, pct1, toRunInfo } from "@/lib/experiments/data";
import { experimentResults, type Attempt } from "@/lib/experiments/stats";
import { syncRun } from "@/lib/experiments/sync";
import { fetchAll } from "@/lib/reports/common";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { getServerSupabase } from "@/lib/supabase/server";
import { fmtDateTime, fmtTime, kigaliDate } from "@/lib/time";
import { StartExperimentForm } from "./_components/start-form";

export const metadata: Metadata = { title: "Experiments" };

export default async function ExperimentsPage() {
  await requireRole("admin");
  const db = await getServerSupabase();

  const { data: active } = await db.from("experiment_runs").select("id").eq("status", "active").maybeSingle();
  if (active) await syncRun(getAdminSupabase(), active.id);

  const [{ data: runs, error }, attempts, { data: settings }, { data: open }] = await Promise.all([
    db.from("experiment_runs").select(RUN_SELECT).order("started_at", { ascending: false }),
    fetchAll<{ run_id: string; id: string; card_uid: string; is_shared: boolean; scan_event_id: string | null; method: Attempt["method"]; verification: Attempt["verification"]; detected: boolean | null; duration_ms: number | null; attempted_at: string }>(
      () => db.from("experiment_attempts").select("run_id, id, card_uid, is_shared, scan_event_id, method, verification, detected, duration_ms, attempted_at").order("id"),
      "experiment attempts",
    ),
    db.from("settings").select("verify_rate_pct").is("course_id", null).maybeSingle(),
    db.from("class_sessions").select("id, session_date, opened_at, courses(code, name), rooms:room_id(name)").eq("status", "open").order("opened_at"),
  ]);
  if (error) throw new Error(error.message);

  const list = (runs ?? []).map((r) => {
    const info = toRunInfo(r);
    const mine: Attempt[] = attempts.filter((a) => a.run_id === info.id).map((a) => ({
      id: a.id, cardUid: a.card_uid, isShared: a.is_shared, scanEventId: a.scan_event_id, method: a.method,
      verification: a.verification, detected: a.detected, durationMs: a.duration_ms, attemptedAt: a.attempted_at,
    }));
    return { info, results: experimentResults(mine, info.verify_rate_pct) };
  });
  const running = list.find((r) => r.info.status === "active");

  type OpenRow = { id: string; session_date: string; opened_at: string | null; courses: { code: string; name: string } | null; rooms: { name: string } | null };
  const sessions = ((open ?? []) as unknown as OpenRow[]).map((s) => ({
    id: s.id,
    label: `${s.courses ? `${s.courses.code} ${s.courses.name}` : "Class"}${s.rooms ? `, ${s.rooms.name}` : ""}${s.session_date === kigaliDate() ? "" : `, ${s.session_date}`}${s.opened_at ? ` (open since ${fmtTime(s.opened_at)})` : ""}`,
  }));

  return (
    <>
      <PageHeader
        title="Experiments"
        description="Measure the random fingerprint check: volunteers tap each other's cards on cue, and the results compare the detection rate with the expected 1 − (1 − p)^n."
      />

      <div className="grid grid-cols-1 gap-6">
        {running ? (
          <Panel title="Running now" action={<SessionBadge state="open">Active</SessionBadge>}>
            <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
              <div className="min-w-0">
                <p className="font-medium">{running.info.name}</p>
                <p className="text-sm text-muted-foreground">
                  {running.info.verify_rate_pct}% verification · {running.info.session ? running.info.session.course : "every class"} · since {fmtTime(running.info.started_at)}
                </p>
                <p className="mt-1 text-sm nums">
                  {running.results.counts.done} attempts so far, {running.results.shared.attempts} with a borrowed card, {running.results.shared.detected} detected
                </p>
              </div>
              <Link href={`/admin/experiments/${running.info.id}`} className="text-sm font-medium underline underline-offset-4">Open the run</Link>
            </div>
          </Panel>
        ) : (
          <Panel title="Start an experiment">
            <StartExperimentForm defaultRate={settings?.verify_rate_pct ?? 20} sessions={sessions} />
            <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
              While it runs, every scan is tagged and card taps use this rate instead of the normal setting. Only one run can be active.
            </p>
          </Panel>
        )}

        <Panel title="All runs">
          {list.length === 0 ? <Empty>No experiments yet.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-normal">Run</th>
                    <th className="px-2 py-2 font-normal">Started</th>
                    <th className="px-2 py-2 text-right font-normal">Rate</th>
                    <th className="px-2 py-2 text-right font-normal">Attempts</th>
                    <th className="px-2 py-2 text-right font-normal">Shared</th>
                    <th className="px-2 py-2 text-right font-normal">Detected</th>
                    <th className="px-4 py-2 text-right font-normal">False alarms</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map(({ info, results: r }) => (
                    <tr key={info.id} className="border-t border-border/70">
                      <td className="px-4 py-2.5">
                        <Link href={`/admin/experiments/${info.id}`} className="font-medium hover:underline">{info.name}</Link>
                        <div className="text-xs text-muted-foreground">
                          {info.status === "active" ? "Running" : "Completed"} · {info.session ? info.session.course : "every class"}
                        </div>
                      </td>
                      <td className="px-2 py-2.5 whitespace-nowrap">{fmtDateTime(info.started_at)}</td>
                      <td className="px-2 py-2.5 text-right font-mono text-xs nums">{info.verify_rate_pct}%</td>
                      <td className="px-2 py-2.5 text-right font-mono text-xs nums">{r.counts.done}</td>
                      <td className="px-2 py-2.5 text-right font-mono text-xs nums">{r.shared.attempts}</td>
                      <td className="px-2 py-2.5 text-right font-mono text-xs nums whitespace-nowrap">
                        {r.shared.detected} <span className="text-muted-foreground">({pct1(r.shared.rate)})</span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs nums">{r.genuine.falseAlarms}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
