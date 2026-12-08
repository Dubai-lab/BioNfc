import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { buildReport, parseRange, REPORT_KINDS, type ReportKind } from "@/lib/reports";
import { renderReportPdf } from "@/lib/reports/pdf";
import { toCsv } from "@/lib/csv";

/** GET /api/export/report/<kind>?from=&to=&format=csv|pdf[&below=1] — admin only. CSV holds the main table; PDF holds everything. */
export async function GET(req: Request, ctx: RouteContext<"/api/export/report/[kind]">) {
  const me = await getCurrentProfile();
  if (!me || !me.active || me.must_change_password) return NextResponse.json({ error: "Sign in first", code: "unauthorized" }, { status: 401 });
  if (me.role !== "admin") return NextResponse.json({ error: "Reports are for administrators", code: "forbidden" }, { status: 403 });

  const { kind } = await ctx.params;
  if (!REPORT_KINDS.includes(kind as ReportKind)) return NextResponse.json({ error: "Unknown report", code: "not_found" }, { status: 404 });
  const url = new URL(req.url);
  const sp = Object.fromEntries(url.searchParams);
  const range = parseRange(sp);
  const format = sp.format === "pdf" ? "pdf" : "csv";

  try {
    const report = await buildReport(await getServerSupabase(), kind as ReportKind, range, { onlyBelow: sp.below === "1" });
    const name = `biofrid-${kind}-${range.from}-to-${range.to}`;
    if (format === "pdf") {
      return new NextResponse(renderReportPdf(report), {
        headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}.pdf"`, "cache-control": "no-store" },
      });
    }
    const main = report.tables[0];
    return new NextResponse(toCsv([main.columns, ...main.rows]), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"`, "cache-control": "no-store" },
    });
  } catch (err) {
    console.error("[export]", err);
    return NextResponse.json({ error: "The report could not be built; see the server log", code: "report_failed" }, { status: 500 });
  }
}
