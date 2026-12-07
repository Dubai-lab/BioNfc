import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Active instructors for pickers. */
export async function listInstructors(db: SupabaseClient) {
  const { data, error } = await db.from("instructors").select("staff_number, profiles!inner(id, full_name, active)").eq("profiles.active", true);
  if (error) throw new Error(error.message);
  return (data ?? [])
    .map((r) => {
      const p = r.profiles as unknown as { id: string; full_name: string };
      return { id: p.id, full_name: p.full_name, staff_number: r.staff_number };
    })
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

export const WEEKDAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const WEEKDAYS_LONG = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export const hm = (t: string) => t.slice(0, 5);
