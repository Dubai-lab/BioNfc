import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { kigaliDate, kigaliToUtc, kigaliWeekday } from "@/lib/time";

export interface TodayClass {
  slotId: string;
  courseId: string;
  code: string;
  name: string;
  instructor: string | null;
  room: string | null;
  start: Date;
  end: Date;
  session: { id: string; status: string; opened_at: string | null; closed_at: string | null; closed_by: string | null } | null;
  state: "not_started" | "open" | "closed" | "late";
}

interface SlotRow {
  id: string;
  start_time: string;
  end_time: string;
  valid_from: string | null;
  valid_to: string | null;
  rooms: { name: string } | null;
  courses: { id: string; code: string; name: string; instructor_id: string | null; instructors: { profiles: { full_name: string } | null } | null } | null;
}

/** Today's timetable (Kigali) merged with any sessions already opened. RLS decides what the caller sees. */
export async function getTodayClasses(
  supabase: SupabaseClient,
  opts: { instructorId?: string; lateAlertMin: number; now?: Date },
): Promise<TodayClass[]> {
  const now = opts.now ?? new Date();
  const date = kigaliDate(now);

  const { data: slots, error } = await supabase
    .from("timetable_slots")
    .select("id, start_time, end_time, valid_from, valid_to, rooms(name), courses!inner(id, code, name, instructor_id, instructors(profiles(full_name)))")
    .eq("weekday", kigaliWeekday(now))
    .order("start_time");
  if (error) throw new Error(`Timetable: ${error.message}`);

  const rows = (slots as unknown as SlotRow[]).filter(
    (s) =>
      s.courses &&
      (!opts.instructorId || s.courses.instructor_id === opts.instructorId) &&
      (!s.valid_from || s.valid_from <= date) &&
      (!s.valid_to || s.valid_to >= date),
  );

  const { data: sessions, error: sErr } = await supabase
    .from("class_sessions")
    .select("id, timetable_slot_id, status, opened_at, closed_at, closed_by")
    .eq("session_date", date);
  if (sErr) throw new Error(`Sessions: ${sErr.message}`);

  return rows.map((s) => {
    const start = kigaliToUtc(date, s.start_time);
    const end = kigaliToUtc(date, s.end_time);
    const session = sessions?.find((x) => x.timetable_slot_id === s.id) ?? null;
    let state: TodayClass["state"] = "not_started";
    if (session?.status === "open") state = "open";
    else if (session?.status === "closed") state = "closed";
    else if (now.getTime() > start.getTime() + opts.lateAlertMin * 60_000) state = "late";
    return {
      slotId: s.id,
      courseId: s.courses!.id,
      code: s.courses!.code,
      name: s.courses!.name,
      instructor: s.courses!.instructors?.profiles?.full_name ?? null,
      room: s.rooms?.name ?? null,
      start,
      end,
      session,
      state,
    };
  });
}

export async function getGlobalSettings(supabase: SupabaseClient) {
  const { data, error } = await supabase.from("settings").select("*").is("course_id", null).single();
  if (error) throw new Error(`Settings: ${error.message}`);
  return data as {
    checkin_opens_before_min: number; on_time_until_min: number; late_until_min: number;
    instructor_late_alert_min: number; min_teaching_pct: number; checkout_grace_min: number;
    attendance_warning_pct: number; verify_rate_pct: number; verify_timeout_s: number;
    rapid_tap_window_s: number; flagged_verify_sessions: number; email_proxy_alerts: boolean;
  };
}
