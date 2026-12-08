import { Empty, Panel } from "@/components/stat";
import type { ReportTable } from "@/lib/reports/common";
import { cn } from "@/lib/utils";

/** One report table: numbers right-aligned in mono, flagged cells in the proxy colour. */
export function ReportTableView({ t, empty = "No data in this period." }: { t: ReportTable; empty?: string }) {
  const num = new Set(t.numeric ?? []);
  return (
    <Panel title={t.title}>
      {t.rows.length === 0 ? <Empty>{empty}</Empty> : (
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
