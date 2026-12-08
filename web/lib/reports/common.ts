import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, differenceInCalendarDays, format, parseISO } from "date-fns";
import { kigaliDate, kigaliToUtc } from "@/lib/time";

export type Cell = string | number | null;

export interface ReportTable {
  title: string;
  columns: string[];
  rows: Cell[][];
  /** columns (by index) that hold numbers, right-aligned on screen and in the PDF */
  numeric?: number[];
}

/** What every report returns: rendered on the page, and exported as CSV (main table) or PDF (all of it). */
export interface Report {
  kind: ReportKind | "experiment";
  title: string;
  description: string;
  summary: [string, string][];
  tables: ReportTable[];
  /** shown under the tables (method notes for the project report) */
  notes?: string[];
  /** a line chart drawn after the summary in the PDF (values 0..1 on the y axis) */
  chart?: LineChart;
}

export interface LineChart {
  title: string;
  xLabel: string;
  yLabel: string;
  series: { name: string; color: string; dashed?: boolean; points: { x: number; y: number }[] }[];
}

export const REPORT_KINDS = ["courses", "students", "instructors", "proxy", "verification"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export interface Range {
  from: string; // Kigali yyyy-MM-dd, inclusive
  to: string; // inclusive
  fromUtc: string;
  toUtcExclusive: string;
  label: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** ?from=&to= (Kigali dates). Default: the last 30 days up to today. At most one year. */
export function parseRange(sp: { from?: string | string[]; to?: string | string[] }, today = kigaliDate()): Range {
  const pick = (v: string | string[] | undefined) => (typeof v === "string" && DAY.test(v) && !Number.isNaN(parseISO(v).getTime()) ? v : null);
  let to = pick(sp.to) ?? today;
  let from = pick(sp.from) ?? format(addDays(parseISO(to), -29), "yyyy-MM-dd");
  if (from > to) [from, to] = [to, from];
  if (differenceInCalendarDays(parseISO(to), parseISO(from)) > 366) from = format(addDays(parseISO(to), -366), "yyyy-MM-dd");
  const fmt = (d: string) => format(parseISO(d), "EEE d MMM yyyy");
  return {
    from, to,
    fromUtc: kigaliToUtc(from, "00:00").toISOString(),
    toUtcExclusive: kigaliToUtc(format(addDays(parseISO(to), 1), "yyyy-MM-dd"), "00:00").toISOString(),
    label: from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`,
  };
}

/** Reads every row of a query, 1000 at a time (PostgREST caps a response at 1000 rows). */
export async function fetchAll<T>(make: () => { range: (a: number, b: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> }, label: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make().range(from, from + 999);
    if (error) throw new Error(`${label}: ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return out;
  }
}

export const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);
export const pctText = (v: number | null) => (v === null ? "—" : `${v}%`);
export const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export type SessionRow = {
  id: string; course_id: string; timetable_slot_id: string | null; session_date: string; scheduled_start: string; scheduled_end: string;
  opened_at: string | null; closed_at: string | null; closed_by: string | null;
  flags: { teaching_pct?: number; early_end?: boolean; auto_closed?: boolean; instructor_late?: boolean; late_by_min?: number } | null;
  courses: { code: string; name: string; instructor_id: string | null } | null;
  attendance_records: {
    student_id: string; check_in_status: "on_time" | "late" | null; final_status: import("@/lib/attendance/status").FinalStatus | null;
    override_status: import("@/lib/attendance/status").FinalStatus | null; suspected_proxy: boolean; proxy_review: "pending" | "confirmed" | "cleared" | null;
  }[];
};

/** Sessions in the range with their attendance. */
export function sessionsInRange(db: SupabaseClient, r: Range) {
  return fetchAll<SessionRow>(() => db.from("class_sessions")
    .select("id, course_id, timetable_slot_id, session_date, scheduled_start, scheduled_end, opened_at, closed_at, closed_by, flags, courses(code, name, instructor_id), attendance_records(student_id, check_in_status, final_status, override_status, suspected_proxy, proxy_review)")
    .gte("session_date", r.from).lte("session_date", r.to)
    .order("scheduled_start"), "sessions");
}

/** Warning threshold per course (course override, else global). */
export async function thresholds(db: SupabaseClient): Promise<(courseId: string) => number> {
  const { data, error } = await db.from("settings").select("course_id, attendance_warning_pct");
  if (error) throw new Error(`settings: ${error.message}`);
  const global = data?.find((s) => s.course_id === null)?.attendance_warning_pct ?? 75;
  return (id) => data?.find((s) => s.course_id === id)?.attendance_warning_pct ?? global;
}
