import { formatInTimeZone } from "date-fns-tz";
import type { Effect, Slot } from "@/lib/attendance/types";
import { TZ } from "@/lib/time";

/** A reader counts as offline after this long without any request (heartbeats come every 60 s). */
export const OFFLINE_AFTER_MS = 5 * 60_000;
/** Only worth an alert from shortly before a class until its end. */
const LEAD_MS = 15 * 60_000;

/**
 * "The reader in Room B has been offline for 12 min during 102 Mathematics" (admin alert, once per
 * device and day). Pure: the caller passes the room's slots for today and the device's last contact.
 */
export function deviceOfflineAlerts(
  device: { id: string; name: string; active: boolean; lastSeenAt: Date | null },
  roomName: string,
  slots: Slot[],
  now: Date,
): Effect[] {
  if (!device.active) return [];
  const silentMs = device.lastSeenAt ? now.getTime() - device.lastSeenAt.getTime() : Infinity;
  if (silentMs < OFFLINE_AFTER_MS) return [];
  const slot = slots.find((s) => now.getTime() >= s.start.getTime() - LEAD_MS && now.getTime() < s.end.getTime());
  if (!slot) return [];
  const since = device.lastSeenAt ? `for ${Math.round(silentMs / 60_000)} min` : "and has never connected";
  return [{
    type: "alert",
    alert: {
      type: "device_offline", sessionId: null, courseId: slot.courseId, subjectId: null, recipients: "admin", instructorId: slot.instructorId,
      message: `${device.name} (${roomName}) has been offline ${since}, during ${slot.courseName} ${slot.courseCode}. Scans are kept on its SD card and sent when it is back, but check its power and Wi-Fi.`,
      dedupeKey: `device_offline:${device.id}:${formatInTimeZone(now, TZ, "yyyy-MM-dd")}`,
    },
  }];
}
