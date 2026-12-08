import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fmtDate, fmtTime } from "@/lib/time";
import { avg, fetchAll, pct, pctText, type Range, type Report } from "./common";

export const TRIGGER: Record<string, string> = {
  random: "Random check", rapid_tap: "Rapid tap (two cards in a row)", flagged_card: "Flagged card", high_security: "High-security class", forced: "Forced (simulator)",
};

type Ev = {
  id: string; kind: string; credential_type: string | null; result: string; reason: string | null; verify_reasons: string[] | null;
  duration_ms: number | null; session_id: string | null; profile_id: string | null; device_time: string | null; received_at: string;
  details: { expected_profile_id?: string | null; card_uid?: string | null } | null;
};

/** Scan log in the period, by device time (falls back to arrival time for server-made rows). */
function eventsInRange(db: SupabaseClient, r: Range) {
  return fetchAll<Ev>(() => db.from("scan_events")
    .select("id, kind, credential_type, result, reason, verify_reasons, duration_ms, session_id, profile_id, device_time, received_at, details")
    .or(`and(device_time.gte.${r.fromUtc},device_time.lt.${r.toUtcExclusive}),and(device_time.is.null,received_at.gte.${r.fromUtc},received_at.lt.${r.toUtcExclusive})`)
    .order("received_at"), "scan events");
}

const secs = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(1)} s`);
const isTimeout = (e: Ev) => e.reason === "timeout" || e.reason === "expired";

// ---------------------------------------------------------------- verification statistics

export async function verificationReport(db: SupabaseClient, r: Range): Promise<Report> {
  const [events, settings] = await Promise.all([eventsInRange(db, r), db.from("settings").select("verify_rate_pct").is("course_id", null).single()]);
  const configured = settings.data?.verify_rate_pct ?? null;

  const cardTaps = events.filter((e) => e.kind === "scan" && e.credential_type === "card");
  const accepted = cardTaps.filter((e) => ["CHECKED_IN", "CHECKED_OUT", "VERIFY_REQUIRED"].includes(e.result));
  const asked = accepted.filter((e) => e.result === "VERIFY_REQUIRED");
  const reasonCount = (k: string) => asked.filter((e) => e.verify_reasons?.includes(k)).length;
  const verifies = events.filter((e) => e.result === "VERIFIED" || e.result === "SUSPECTED_PROXY");
  const passed = verifies.filter((e) => e.result === "VERIFIED").length;
  const timeouts = verifies.filter((e) => e.result === "SUSPECTED_PROXY" && isTimeout(e)).length;
  const failed = verifies.length - passed - timeouts;

  const ms = (xs: Ev[]) => avg(xs.map((e) => e.duration_ms).filter((d): d is number => typeof d === "number"));
  const cardOnly = ms(cardTaps.filter((e) => e.result === "CHECKED_IN" || e.result === "CHECKED_OUT"));
  const tapBeforeCheck = ms(asked);
  const fingerStep = ms(verifies.filter((e) => e.kind === "verify" && e.reason !== "expired"));
  const cardFinger = tapBeforeCheck !== null && fingerStep !== null ? tapBeforeCheck + fingerStep : null;
  const fingerOnly = ms(events.filter((e) => e.kind === "scan" && e.credential_type === "fingerprint" && (e.result === "CHECKED_IN" || e.result === "CHECKED_OUT")));

  return {
    kind: "verification",
    title: "Fingerprint verification statistics",
    description: "How often a card tap was followed by a fingerprint check, why, and how those checks ended. Times are measured by the reader.",
    summary: [
      ["Period", r.label],
      ["Card taps accepted", String(accepted.length)],
      ["Checks asked", `${asked.length} (${pctText(pct(asked.length, accepted.length))})`],
      ["Random checks", `${reasonCount("random")} (${pctText(pct(reasonCount("random"), accepted.length))}; setting ${configured ?? "—"}%)`],
      ["Passed / failed / timed out", `${passed} / ${failed} / ${timeouts}`],
    ],
    tables: [
      {
        title: "Why a fingerprint was asked for",
        columns: ["Trigger", "Checks", "Share of accepted taps"],
        rows: ["random", "rapid_tap", "flagged_card", "high_security", "forced"].map((k) => [TRIGGER[k], reasonCount(k), pctText(pct(reasonCount(k), accepted.length))]),
        numeric: [1, 2],
      },
      {
        title: "How the checks ended",
        columns: ["Outcome", "Count", "Share"],
        rows: [
          ["Passed (finger matched the card owner)", passed, pctText(pct(passed, verifies.length))],
          ["Failed (another person's finger, or not recognised)", failed, pctText(pct(failed, verifies.length))],
          ["Timed out (no finger within the time limit)", timeouts, pctText(pct(timeouts, verifies.length))],
        ],
        numeric: [1, 2],
      },
      {
        title: "Average time per student at the reader",
        columns: ["Method", "Scans", "Average time"],
        rows: [
          ["Card only", cardTaps.filter((e) => e.result === "CHECKED_IN" || e.result === "CHECKED_OUT").length, secs(cardOnly)],
          ["Card + fingerprint", asked.length, secs(cardFinger)],
          ["Fingerprint only", events.filter((e) => e.kind === "scan" && e.credential_type === "fingerprint" && (e.result === "CHECKED_IN" || e.result === "CHECKED_OUT")).length, secs(fingerOnly)],
        ],
        numeric: [1, 2],
      },
    ],
    notes: [
      "The random share should be close to the verify-rate setting; the total share is higher because rapid taps, flagged cards and high-security classes always ask.",
      "Card + fingerprint = average tap time when a check was asked + average time from the “Place finger” screen to the result.",
    ],
  };
}

// ---------------------------------------------------------------- proxy attempts

export async function proxyReport(db: SupabaseClient, r: Range): Promise<Report> {
  const [recs, events] = await Promise.all([
    fetchAll<{
      id: string; session_id: string; student_id: string; check_in_verification: string | null; check_out_verification: string | null;
      proxy_review: "pending" | "confirmed" | "cleared" | null;
      students: { reg_number: string; profiles: { full_name: string } | null } | null;
      class_sessions: { session_date: string; scheduled_start: string; courses: { code: string; name: string } | null } | null;
    }>(() => db.from("attendance_records")
      .select("id, session_id, student_id, check_in_verification, check_out_verification, proxy_review, students(reg_number, profiles(full_name)), class_sessions!inner(session_date, scheduled_start, courses(code, name))")
      .eq("suspected_proxy", true)
      .gte("class_sessions.session_date", r.from).lte("class_sessions.session_date", r.to), "proxy records"),
    eventsInRange(db, r),
  ]);
  const evidence = events.filter((e) => e.result === "SUSPECTED_PROXY");
  const owners = await db.from("profiles").select("id, full_name").in("id", [...new Set(evidence.map((e) => e.profile_id).filter((x): x is string => !!x))]);
  const nameOf = new Map((owners.data ?? []).map((p) => [p.id, p.full_name]));

  const rows = recs
    .sort((a, b) => (a.class_sessions?.scheduled_start ?? "").localeCompare(b.class_sessions?.scheduled_start ?? ""))
    .map((x) => {
      const ev = evidence.filter((e) => e.session_id === x.session_id && (e.details?.expected_profile_id ?? null) === x.student_id);
      const triggers = [...new Set(ev.flatMap((e) => e.verify_reasons ?? []))];
      const fingers = [...new Set(ev.map((e) => (e.profile_id && e.profile_id !== x.student_id ? nameOf.get(e.profile_id) ?? "another person" : isTimeout(e) ? "no finger" : "not recognised")))];
      const step = [x.check_in_verification, x.check_out_verification].some((v) => v === "timeout") && ![x.check_in_verification, x.check_out_verification].some((v) => v === "failed") ? "No finger in time" : "Wrong finger";
      return {
        student: x.students?.profiles?.full_name ?? "", course: x.class_sessions?.courses ? `${x.class_sessions.courses.code} ${x.class_sessions.courses.name}` : "",
        triggers, review: x.proxy_review ?? "pending", step,
        cells: [
          x.class_sessions ? `${fmtDate(x.class_sessions.session_date)} ${fmtTime(x.class_sessions.scheduled_start)}` : "",
          x.class_sessions?.courses ? `${x.class_sessions.courses.code} ${x.class_sessions.courses.name}` : "",
          x.students?.reg_number ?? "", x.students?.profiles?.full_name ?? "",
          step, fingers.join(", ") || "—", triggers.map((t) => TRIGGER[t] ?? t).join(", ") || "—",
          x.proxy_review === "confirmed" ? "Confirmed proxy" : x.proxy_review === "cleared" ? "Cleared" : "Waiting",
        ] as (string | number)[],
      };
    });

  const group = (key: (x: (typeof rows)[number]) => string[]) => {
    const m = new Map<string, { n: number; confirmed: number; cleared: number; pending: number }>();
    for (const x of rows) for (const k of key(x)) {
      const e = m.get(k) ?? { n: 0, confirmed: 0, cleared: 0, pending: 0 };
      e.n++;
      if (x.review === "confirmed") e.confirmed++; else if (x.review === "cleared") e.cleared++; else e.pending++;
      m.set(k, e);
    }
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, e]) => [k, e.n, e.confirmed, e.cleared, e.pending]);
  };
  const confirmed = rows.filter((x) => x.review === "confirmed").length;
  const cleared = rows.filter((x) => x.review === "cleared").length;

  return {
    kind: "proxy",
    title: "Proxy attempts",
    description: "Attendance records where a fingerprint check after a card tap failed. Confirmed = a proxy; cleared = it was the card owner after all (counts as a false alarm).",
    summary: [
      ["Period", r.label],
      ["Suspected proxies", String(rows.length)],
      ["Confirmed", String(confirmed)],
      ["Cleared (false alarms)", String(cleared)],
      ["Waiting for review", String(rows.length - confirmed - cleared)],
    ],
    tables: [
      {
        title: "Cases",
        columns: ["Class", "Course", "Reg number", "Student (card owner)", "What happened", "Finger matched", "Why checked", "Review"],
        rows: rows.map((x) => x.cells),
      },
      { title: "By student", columns: ["Student", "Cases", "Confirmed", "Cleared", "Waiting"], rows: group((x) => [x.student]), numeric: [1, 2, 3, 4] },
      { title: "By course", columns: ["Course", "Cases", "Confirmed", "Cleared", "Waiting"], rows: group((x) => [x.course]), numeric: [1, 2, 3, 4] },
      { title: "By trigger", columns: ["Why checked", "Cases", "Confirmed", "Cleared", "Waiting"], rows: group((x) => (x.triggers.length ? x.triggers.map((t) => TRIGGER[t] ?? t) : ["Unknown"])), numeric: [1, 2, 3, 4] },
    ],
  };
}
