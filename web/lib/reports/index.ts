import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { courseReport, instructorReport, studentReport } from "./attendance";
import { proxyReport, verificationReport } from "./verification";
import type { Range, Report, ReportKind } from "./common";

export * from "./common";

export function buildReport(db: SupabaseClient, kind: ReportKind, range: Range, opts: { onlyBelow?: boolean } = {}): Promise<Report> {
  switch (kind) {
    case "courses": return courseReport(db, range);
    case "students": return studentReport(db, range, opts.onlyBelow);
    case "instructors": return instructorReport(db, range);
    case "proxy": return proxyReport(db, range);
    case "verification": return verificationReport(db, range);
  }
}
