import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { toCsv } from "@/lib/csv";
import { experimentReport, getRunData } from "@/lib/experiments/data";
import { syncRun } from "@/lib/experiments/sync";
import { renderReportPdf } from "@/lib/reports/pdf";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { getServerSupabase } from "@/lib/supabase/server";

const TABLES = { curve: 0, cards: 1, time: 2, attempts: 3 } as const;

/**
 * GET /api/export/experiment/<id>?format=csv|pdf[&table=attempts|curve|cards|time], admin only.
 * The PDF holds everything (with the chart); a CSV holds one table, the attempts by default.
 */
export async function GET(req: Request, ctx: RouteContext<"/api/export/experiment/[id]">) {
  const me = await getCurrentProfile();
  if (!me || !me.active || me.must_change_password) return NextResponse.json({ error: "Sign in first", code: "unauthorized" }, { status: 401 });
  if (me.role !== "admin") return NextResponse.json({ error: "Experiments are for administrators", code: "forbidden" }, { status: 403 });

  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Unknown experiment", code: "not_found" }, { status: 404 });
  const sp = new URL(req.url).searchParams;
  const format = sp.get("format") === "pdf" ? "pdf" : "csv";
  const table = (sp.get("table") ?? "attempts") as keyof typeof TABLES;
  if (!(table in TABLES)) return NextResponse.json({ error: "table is attempts, curve, cards or time", code: "bad_request" }, { status: 400 });

  try {
    const db = await getServerSupabase();
    const { data: run } = await db.from("experiment_runs").select("status").eq("id", id).maybeSingle();
    if (!run) return NextResponse.json({ error: "Unknown experiment", code: "not_found" }, { status: 404 });
    if (run.status === "active") await syncRun(getAdminSupabase(), id);
    const data = await getRunData(db, id);
    if (!data) return NextResponse.json({ error: "Unknown experiment", code: "not_found" }, { status: 404 });

    const report = experimentReport(data);
    const slug = data.run.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "run";
    const name = `biofrid-experiment-${slug}`;
    if (format === "pdf") {
      return new NextResponse(renderReportPdf(report), {
        headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}.pdf"`, "cache-control": "no-store" },
      });
    }
    const t = report.tables[TABLES[table]];
    return new NextResponse(toCsv([t.columns, ...t.rows]), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}-${table}.csv"`, "cache-control": "no-store" },
    });
  } catch (err) {
    console.error("[export experiment]", err);
    return NextResponse.json({ error: "The export could not be built; see the server log", code: "export_failed" }, { status: 500 });
  }
}
