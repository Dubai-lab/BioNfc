/**
 * Types for the attendance rules engine (engine.ts).
 * Framework-free: no Next.js, no Supabase. All Dates are absolute instants (UTC);
 * Kigali wall-clock times are converted with lib/time.ts.
 */

export type Role = "admin" | "instructor" | "student";
export type CredentialType = "card" | "fingerprint";
export type ScanMethod = "card" | "fingerprint" | "manual";
export type CheckInStatus = "on_time" | "late";
export type VerificationStatus = "not_required" | "passed" | "failed" | "timeout";
export type ProxyReview = "pending" | "confirmed" | "cleared";
export type FinalStatus = "present" | "late" | "no_checkout" | "suspected_proxy" | "absent";
export type ClosedBy = "instructor" | "system" | "admin";
export type Led = "green" | "red" | "none";

/** Section 7 result codes. */
export type ResultCode =
  | "SESSION_OPENED"
  | "SESSION_CLOSED"
  | "NEED_COURSE_CODE"
  | "CHECKED_IN"
  | "CHECKED_OUT"
  | "VERIFY_REQUIRED"
  | "VERIFIED"
  | "SUSPECTED_PROXY"
  | "REJECTED"
  | "ALREADY_DONE"
  | "UNKNOWN_CREDENTIAL"
  | "ACTION_DONE";

export type RejectReason =
  | "account_disabled"
  | "admin_use_menu"
  | "instructor_needs_fingerprint"
  | "no_class_scheduled"
  | "session_already_closed"
  | "wrong_course_code"
  | "not_in_course"
  | "class_not_open"
  | "no_class_now"
  | "session_closed"
  | "too_early"
  | "checkin_closed"
  | "too_early_checkout"
  | "checkout_closed"
  | "no_open_session"
  | "not_instructor"
  | "invalid_time"
  | "verification_not_found";

export type AlreadyReason =
  | "already_checked_in"
  | "already_checked_out"
  | "class_already_open"
  | "verification_pending"
  | "verification_resolved";

/** Why a card tap must be confirmed with a fingerprint (section 6.4). */
export type VerifyReason = "random" | "rapid_tap" | "flagged_card" | "high_security" | "forced" | "offline_device";

/** Global settings merged with per-course overrides (section 6.1). */
export interface Settings {
  checkin_opens_before_min: number;
  on_time_until_min: number;
  late_until_min: number;
  instructor_late_alert_min: number;
  min_teaching_pct: number;
  checkout_grace_min: number;
  attendance_warning_pct: number;
  verify_rate_pct: number;
  verify_timeout_s: number;
  rapid_tap_window_s: number;
  flagged_verify_sessions: number;
}

export const DEFAULT_SETTINGS: Settings = {
  checkin_opens_before_min: 10,
  on_time_until_min: 15,
  late_until_min: 30,
  instructor_late_alert_min: 15,
  min_teaching_pct: 50,
  checkout_grace_min: 15,
  attendance_warning_pct: 75,
  verify_rate_pct: 20,
  verify_timeout_s: 10,
  rapid_tap_window_s: 3,
  flagged_verify_sessions: 3,
};

export interface Person {
  id: string;
  role: Role;
  fullName: string;
  active: boolean;
  cardUid: string | null;
}

/** One timetable slot on a given day, as absolute instants. */
export interface Slot {
  id: string;
  courseId: string;
  courseCode: string;
  courseName: string;
  instructorId: string | null;
  start: Date;
  end: Date;
}

export interface SessionFlags {
  instructor_late?: boolean;
  late_by_min?: number;
  auto_closed?: boolean;
  early_end?: boolean;
  teaching_pct?: number;
}

export interface Session {
  id: string;
  slotId: string | null;
  courseId: string;
  courseCode: string;
  courseName: string;
  instructorId: string | null;
  scheduledStart: Date;
  scheduledEnd: Date;
  openedAt: Date;
  openedBy: string | null;
  checkoutFrom: Date | null; // null = scheduled end
  highSecurity: boolean;
  closedAt: Date | null;
  closedBy: ClosedBy | null;
  flags: SessionFlags;
}

export interface Attendance {
  sessionId: string;
  studentId: string;
  checkInAt: Date | null;
  checkInStatus: CheckInStatus | null;
  checkInMethod: ScanMethod | null;
  checkInVerification: VerificationStatus | null;
  checkOutAt: Date | null;
  checkOutMethod: ScanMethod | null;
  checkOutVerification: VerificationStatus | null;
  suspectedProxy: boolean;
  proxyReview: ProxyReview | null;
  finalStatus: FinalStatus | null;
}

export interface PendingVerification {
  id: string;
  token: string;
  sessionId: string;
  studentId: string;
  studentName: string;
  cardUid: string;
  kind: "check_in" | "check_out";
  scanAt: Date;
  checkInStatus: CheckInStatus | null;
  reasons: VerifyReason[];
  expiresAt: Date;
  resolved: boolean;
}

export interface CardFlag {
  cardUid: string;
  studentId: string;
  remainingSessions: number;
}

/**
 * Everything the engine needs to know about one classroom device.
 * The live API loads just the relevant rows; the offline replay keeps it in memory.
 */
export interface World {
  deviceId: string;
  settings: Settings; // global
  courseSettings: Record<string, Partial<Settings>>; // per-course overrides
  slots: Slot[]; // today's timetable in this device's room
  sessions: Session[]; // sessions in this room (open, or closed recently)
  attendance: Attendance[];
  enrollments: { courseId: string; studentId: string }[];
  recentCardTaps: { cardUid: string; at: Date }[];
  cardFlags: CardFlag[];
  pending: PendingVerification[];
}

export interface AlertEffect {
  type: "instructor_late" | "suspected_proxy" | "auto_closed" | "early_end" | "device_offline";
  sessionId: string | null;
  courseId: string;
  subjectId: string | null;
  recipients: "admin" | "instructor" | "both";
  instructorId: string | null;
  message: string;
  dedupeKey: string;
}

export type Effect =
  | { type: "session_open"; session: Session }
  | { type: "session_update"; sessionId: string; patch: Partial<Session> }
  | { type: "attendance_upsert"; record: Attendance }
  | { type: "pending_create"; pending: PendingVerification }
  | { type: "pending_resolve"; pendingId: string; outcome: VerificationStatus }
  | { type: "card_flag_set"; flag: CardFlag }
  | { type: "card_flag_consume"; cardUid: string }
  | { type: "recent_tap"; cardUid: string; at: Date }
  | { type: "alert"; alert: AlertEffect };

export interface Outcome {
  result: ResultCode;
  reason?: RejectReason | AlreadyReason;
  lcd: [string, string, string, string];
  led: Led;
  beep: 0 | 1 | 2;
  sessionId: string | null;
  personId: string | null;
  verify?: { token: string; reasons: VerifyReason[]; timeoutS: number; expiresAt: Date };
  /** For VERIFIED / SUSPECTED_PROXY / CHECKED_*: which step was recorded. */
  recorded?: "check_in" | "check_out";
  verification?: VerificationStatus;
  effects: Effect[];
}

export interface ScanInput {
  at: Date;
  credential: { type: CredentialType; value: string };
  /** Resolved by the caller from the card UID or (device, fingerprint slot). null = unknown. */
  person: Person | null;
  keypadInput?: string;
  /** Simulator "force verification" toggle (dev / demos). */
  forceVerify?: boolean;
  /** Experiment run override of verify_rate_pct. */
  verifyRateOverride?: number;
  /** Extra reasons supplied by the caller (offline replay). */
  extraReasons?: VerifyReason[];
}

export interface FingerprintResult {
  /** Owner of the matched slot (resolved by the caller), or null for no finger / no match. */
  matchedProfileId: string | null;
  reason?: "timeout" | "no_match" | "sensor_error";
}

export interface Deps {
  /** Uniform integer in [0, max). Live: crypto.randomInt. Tests: scripted. */
  randomInt: (max: number) => number;
  newId: () => string;
}
