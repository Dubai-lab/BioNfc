import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { getCourseReport } from "@/lib/queries/course-report";
import { getServerSupabase } from "@/lib/supabase/server";
import { STATUS_LABEL } from "@/lib/attendance/status";
import { toCsv } from "@/lib/csv";
import { fmtTime } from "@/lib/time";

/** Course attendance sheet as CSV: one row per student, one column per closed session. Instructor (own courses, via RLS) or admin. */
export async function GET(_req: Request, ctx: RouteContext<"/api/export/course/[id]">) {
  const me = await getCurrentProfile();
  if (!me || !me.active || me.must_change_password) return NextResponse.json({ error: "Sign in first", code: "unauthorized" }, { status: 401 });
  if (me.role === "student") return NextResponse.json({ error: "Not allowed", code: "forbidden" }, { status: 403 });
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Bad course id", code: "bad_request" }, { status: 400 });

  const report = await getCourseReport(await getServerSupabase(), id);
  if (!report) return NextResponse.json({ error: "Course not found", code: "not_found" }, { status: 404 });

  const closed = report.sessions.filter((s) => s.closedAt).reverse(); // oldest first, like a register
  const rows: (string | number | null)[][] = [
    ["Reg number", "Name", "Attended", "Sessions", "Attendance %", "Below threshold", "Suspected proxy", ...closed.map((s) => `${s.date} ${fmtTime(s.scheduledStart)}`)],
    ...report.students.map((st) => [
      st.regNumber, st.name, st.attended, st.decided, st.pct, st.pct !== null && st.pct < report.threshold ? "yes" : "no", st.suspected,
      ...closed.map((s) => { const v = st.bySession[s.id]; return v ? STATUS_LABEL[v] : ""; }),
    ]),
  ];
  const file = `${report.course.code}-${report.course.name.replace(/[^A-Za-z0-9]+/g, "-")}-attendance.csv`;
  return new NextResponse(toCsv(rows), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${file}"`, "cache-control": "no-store" },
  });
}
