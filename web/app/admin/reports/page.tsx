import type { Metadata } from "next";
import Link from "next/link";
import { addDays, format, parseISO, startOfMonth } from "date-fns";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel, Stat } from "@/components/stat";
import { LinkTabs } from "@/components/link-tabs";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { buildReport, parseRange, REPORT_KINDS, type ReportKind, type ReportTable } from "@/lib/reports";
import { kigaliDate } from "@/lib/time";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Reports" };

const LABEL: Record<ReportKind, string> = {
  courses: "Courses", students: "Students", instructors: "Instructors", proxy: "Proxy attempts", verification: "Verification",
};

function TableView({ t }: { t: ReportTable }) {
  const num = new Set(t.numeric ?? []);
  return (
    <Panel title={t.title}>
      {t.rows.length === 0 ? <Empty>No data in this period.</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                {t.columns.map((c, i) => <th key={c} className={cn("px-4 py-2 font-normal whitespace-nowrap", num.has(i) && "text-right")}>{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {t.rows.map((r, ri) => (
                <tr key={ri} className="border-t border-border/70">
                  {r.map((c, i) => (
                    <td key={i} className={cn("px-4 py-2.5", num.has(i) ? "text-right font-mono text-xs nums whitespace-nowrap" : i === 0 && "whitespace-nowrap", typeof c === "string" && /^below \d+%$|^Confirmed proxy$/.test(c) && "font-medium text-proxy")}>
                      {c ?? "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export default async function ReportsPage({ searchParams }: PageProps<"/admin/reports">) {
  await requireRole("admin");
  const sp = await searchParams;
  const kind: ReportKind = REPORT_KINDS.includes(sp.tab as ReportKind) ? (sp.tab as ReportKind) : "courses";
  const range = parseRange({ from: sp.from, to: sp.to });
  const onlyBelow = sp.below === "1";
  const report = await buildReport(await getServerSupabase(), kind, range, { onlyBelow });

  const qs = (extra: Record<string, string>) => new URLSearchParams({ tab: kind, from: range.from, to: range.to, ...(onlyBelow ? { below: "1" } : {}), ...extra }).toString();
  const today = kigaliDate();
  const quick = [
    ["Last 7 days", format(addDays(parseISO(today), -6), "yyyy-MM-dd")],
    ["Last 30 days", format(addDays(parseISO(today), -29), "yyyy-MM-dd")],
    ["This month", format(startOfMonth(parseISO(today)), "yyyy-MM-dd")],
  ] as const;
  const exportQs = new URLSearchParams({ from: range.from, to: range.to, ...(onlyBelow ? { below: "1" } : {}) }).toString();

  return (
    <>
      <PageHeader
        title="Reports"
        description={report.description}
        actions={
          <div className="flex gap-2">
            <a href={`/api/export/report/${kind}?${exportQs}&format=csv`} className={buttonVariants({ variant: "outline" })}>CSV</a>
            <a href={`/api/export/report/${kind}?${exportQs}&format=pdf`} className={buttonVariants({ variant: "outline" })}>PDF</a>
          </div>
        }
      />
      <LinkTabs
        className="mb-5 overflow-x-auto"
        tabs={REPORT_KINDS.map((k) => ({ href: `/admin/reports?${new URLSearchParams({ tab: k, from: range.from, to: range.to })}`, label: LABEL[k], active: k === kind }))}
      />

      <form method="get" className="mb-8 flex flex-wrap items-end gap-3">
        <input type="hidden" name="tab" value={kind} />
        <label className="grid gap-1 text-xs text-muted-foreground">From<Input type="date" name="from" defaultValue={range.from} max={today} className="h-9 w-40" /></label>
        <label className="grid gap-1 text-xs text-muted-foreground">To<Input type="date" name="to" defaultValue={range.to} max={today} className="h-9 w-40" /></label>
        {kind === "students" && (
          <label className="flex h-9 items-center gap-2 text-sm">
            <input type="checkbox" name="below" value="1" defaultChecked={onlyBelow} className="accent-[var(--primary)]" />Only below the threshold
          </label>
        )}
        <Button type="submit" variant="outline" className="h-9">Apply</Button>
        <span className="flex flex-wrap gap-3 pb-2 text-xs">
          {quick.map(([label, from]) => (
            <Link key={label} href={`/admin/reports?${qs({ from, to: today })}`} className="text-muted-foreground underline underline-offset-4 hover:text-foreground">{label}</Link>
          ))}
        </span>
      </form>

      <div className="grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-3 xl:grid-cols-5">
        {report.summary.map(([k, v]) => (
          <Stat key={k} label={k} value={<span className={cn(k === "Period" ? "text-base" : v.length > 9 && "text-xl")}>{v}</span>} />
        ))}
      </div>

      <div className="mt-8 grid grid-cols-1 gap-6">
        {report.tables.map((t) => <TableView key={t.title} t={t} />)}
      </div>
      {report.notes?.length ? (
        <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-muted-foreground">{report.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      ) : null}
    </>
  );
}
