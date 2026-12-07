/**
 * Shapes of the device API (docs/DEVICE_API.md) as the device sees them.
 * Client-safe: used by the simulator and by scripts/sim.ts.
 */
import type { Led, ResultCode, Settings, VerifyReason } from "@/lib/attendance/types";

export interface DeviceConfig {
  device: { id: string; name: string; room: string | null; fp_capacity: number };
  roster_version: number;
  settings: Settings;
  course_settings: Record<string, Settings>;
  today: {
    slot_id: string;
    course_code: string;
    course_name: string;
    instructor_id: string | null;
    start: string;
    end: string;
    start_local: string;
    end_local: string;
    session: {
      id: string;
      status: "open" | "closed";
      opened_at: string;
      checkout_from: string;
      high_security: boolean;
      closed_at: string | null;
    } | null;
  }[];
  timetable: {
    slot_id: string;
    weekday: number;
    start_local: string;
    end_local: string;
    valid_from: string | null;
    valid_to: string | null;
    course_code: string;
    course_name: string;
    instructor_id: string | null;
  }[];
  roster: RosterEntry[];
  flagged_cards: { card_uid: string; remaining_sessions: number }[];
  experiment: { id: string; name: string; verify_rate_pct: number } | null;
  server_time: string;
}

export interface RosterEntry {
  person_id: string;
  name_short: string;
  name_lcd: string;
  role: "admin" | "instructor" | "student";
  card_uid: string | null;
  fp_slot: number | null;
  course_codes: string[];
}

/** Reply of /scan, /verify and /instructor/action. */
export interface DeviceReply {
  result: ResultCode;
  reason?: string;
  lcd: string[];
  led: Led;
  beep: 0 | 1 | 2;
  session_id?: string | null;
  verify_token?: string;
  verify_timeout_s?: number;
  duplicate?: boolean;
  server_time: string;
}

export interface DeviceErrorReply {
  error: string;
  code: string;
  server_time?: string;
}

/** One line of /queue.jsonl, sent to POST /events/batch. */
export interface QueuedEvent {
  event_id: string;
  kind: "scan" | "instructor_action";
  device_time: string;
  credential: { type: "card" | "fingerprint"; value: string };
  keypad_input?: string;
  action?: "set_checkout" | "high_security" | "close";
  value?: string;
  device_result: string;
  duration_ms?: number;
  verify?: {
    performed: boolean;
    reasons: Exclude<VerifyReason, "offline_device">[];
    fingerprint_slot?: number | null;
    reason?: "timeout" | "no_match" | "sensor_error";
    duration_ms?: number;
  };
}

export interface BatchReply {
  results: { event_id: string; status: "processed" | "duplicate" | "invalid"; result?: string; discrepancies?: string[]; error?: string }[];
  processed: number;
  server_time: string;
}

export interface DeviceCommand {
  id: string;
  type: "ENROLL" | "READ_CARD" | "DELETE_FINGERPRINT" | "EMPTY_DATABASE" | "SYNC_TIME" | "SYNC_ROSTER" | "REBOOT";
  payload: { slot?: number; profile_id?: string; display_name?: string } | null;
  created_at: string;
}
