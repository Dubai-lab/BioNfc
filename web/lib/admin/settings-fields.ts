import { z } from "zod";
import type { Settings } from "@/lib/attendance/types";

/** The rule settings of CLAUDE.md 6.1, as shown on the Settings page and the course overrides. Ranges match the DB checks. */
export const SETTING_FIELDS: { key: keyof Settings; label: string; unit: string; hint: string; min: number; max: number; group: "windows" | "verify" | "reports" }[] = [
  { key: "checkin_opens_before_min", label: "Check-in opens", unit: "min before start", hint: "Students can tap from this many minutes before the class starts.", min: 0, max: 120, group: "windows" },
  { key: "on_time_until_min", label: "On time until", unit: "min after start", hint: "Check-ins up to this point count as on time.", min: 0, max: 240, group: "windows" },
  { key: "late_until_min", label: "Late until", unit: "min after start", hint: "After this, check-in is refused (\"Check-in closed\").", min: 0, max: 480, group: "windows" },
  { key: "checkout_grace_min", label: "Check-out grace", unit: "min after the end", hint: "Students can still check out this long after the class closes.", min: 0, max: 240, group: "windows" },
  { key: "instructor_late_alert_min", label: "Instructor late alert", unit: "min after start", hint: "Admins are alerted if the class is not opened by then.", min: 0, max: 240, group: "windows" },
  { key: "min_teaching_pct", label: "Minimum teaching time", unit: "% of the slot", hint: "Classes closed earlier are flagged for the admin.", min: 0, max: 100, group: "windows" },
  { key: "verify_rate_pct", label: "Random fingerprint checks", unit: "% of card taps", hint: "How often a card tap is randomly followed by a fingerprint check.", min: 0, max: 100, group: "verify" },
  { key: "verify_timeout_s", label: "Time to place a finger", unit: "seconds", hint: "No finger in time counts as a failed check (suspected proxy).", min: 3, max: 60, group: "verify" },
  { key: "rapid_tap_window_s", label: "Rapid-tap window", unit: "seconds", hint: "Two different cards on one reader within this time: the second is always checked.", min: 0, max: 60, group: "verify" },
  { key: "flagged_verify_sessions", label: "Checks after a suspected proxy", unit: "sessions", hint: "After a suspected proxy, that card is always checked for this many sessions.", min: 0, max: 50, group: "verify" },
  { key: "attendance_warning_pct", label: "Attendance warning below", unit: "%", hint: "Students under this attendance get a warning badge.", min: 0, max: 100, group: "reports" },
];

const intIn = (min: number, max: number, label: string) =>
  z.preprocess(
    (v) => (v === "" || v === null || v === undefined ? null : Number(v)),
    z.number({ error: `${label}: enter a number` }).int(`${label}: whole numbers only`).min(min, `${label}: at least ${min}`).max(max, `${label}: at most ${max}`).nullable(),
  );

/** Global row: every value required. */
export const globalSettingsSchema = z
  .object({
    ...Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, intIn(f.min, f.max, f.label).refine((v) => v !== null, `${f.label} is required`)])),
    email_proxy_alerts: z.boolean(),
  })
  .refine((s) => {
    const x = s as unknown as Record<string, number>;
    return x.late_until_min >= x.on_time_until_min;
  }, { message: "\"Late until\" must be at or after \"On time until\"", path: ["late_until_min"] });

/** Course override row: empty = use the global value. */
export const courseSettingsSchema = z.object(Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, intIn(f.min, f.max, f.label)])));

export type SettingsValues = Record<keyof Settings, number | null>;
