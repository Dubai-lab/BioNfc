import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

/** Every rule and every displayed time uses Kigali time (UTC+2, no DST). */
export const TZ = "Africa/Kigali";

/** 08:03 */
export const fmtTime = (d: Date | string) => formatInTimeZone(new Date(d), TZ, "HH:mm");
/** Mon 17 Nov 2026 */
export const fmtDate = (d: Date | string) => formatInTimeZone(new Date(d), TZ, "EEE d MMM yyyy");
/** Mon 17 Nov 2026, 08:03 */
export const fmtDateTime = (d: Date | string) => formatInTimeZone(new Date(d), TZ, "EEE d MMM yyyy, HH:mm");
/** 2026-11-17 (Kigali calendar date) */
export const kigaliDate = (d: Date = new Date()) => formatInTimeZone(d, TZ, "yyyy-MM-dd");
/** ISO weekday in Kigali: 1 = Monday … 7 = Sunday */
export const kigaliWeekday = (d: Date = new Date()) => Number(formatInTimeZone(d, TZ, "i"));

/** Kigali wall-clock date + time ("2026-11-17", "08:00") → UTC Date */
export const kigaliToUtc = (date: string, time: string) => fromZonedTime(`${date}T${time.slice(0, 5)}:00`, TZ);

/** "morning" | "afternoon" | "evening" in Kigali */
export function greeting(d: Date = new Date()) {
  const h = Number(formatInTimeZone(d, TZ, "H"));
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}
