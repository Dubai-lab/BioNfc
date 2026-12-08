import { describe, expect, it } from "vitest";
import { deviceOfflineAlerts } from "../device-offline";
import type { Slot } from "@/lib/attendance/types";

const k = (hhmm: string) => new Date(`2027-01-11T${hhmm}:00+02:00`);
const slot: Slot = { id: "s1", courseId: "c1", courseCode: "101", courseName: "English", instructorId: "i1", start: k("08:00"), end: k("13:00") };
const dev = (lastSeen: Date | null, active = true) => ({ id: "d1", name: "Room B Device", active, lastSeenAt: lastSeen });

describe("device offline alert", () => {
  it("alerts once per day when the reader is silent during a class", () => {
    const fx = deviceOfflineAlerts(dev(k("08:50")), "Room B", [slot], k("09:00"));
    expect(fx).toHaveLength(1);
    const a = fx[0].type === "alert" ? fx[0].alert : null;
    expect(a?.type).toBe("device_offline");
    expect(a?.recipients).toBe("admin");
    expect(a?.dedupeKey).toBe("device_offline:d1:2027-01-11");
    expect(a?.message).toContain("offline for 10 min");
  });
  it("stays quiet while heartbeats are recent", () => {
    expect(deviceOfflineAlerts(dev(k("08:57")), "Room B", [slot], k("09:00"))).toEqual([]);
  });
  it("stays quiet outside class time (from 15 min before start to the end)", () => {
    expect(deviceOfflineAlerts(dev(k("05:00")), "Room B", [slot], k("07:40"))).toEqual([]);
    expect(deviceOfflineAlerts(dev(k("05:00")), "Room B", [slot], k("07:46"))).toHaveLength(1);
    expect(deviceOfflineAlerts(dev(k("05:00")), "Room B", [slot], k("13:00"))).toEqual([]);
  });
  it("ignores disabled devices and reports never-connected ones", () => {
    expect(deviceOfflineAlerts(dev(null, false), "Room B", [slot], k("09:00"))).toEqual([]);
    const fx = deviceOfflineAlerts(dev(null), "Room B", [slot], k("09:00"));
    expect(fx[0].type === "alert" && fx[0].alert.message).toContain("never connected");
  });
});
