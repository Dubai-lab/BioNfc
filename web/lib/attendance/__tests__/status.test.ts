import { describe, expect, it } from "vitest";
import { attendancePct, countsAsAttended, effectiveStatus } from "../status";

describe("attendance percentage (dashboards)", () => {
  it("override wins over the computed status", () => {
    expect(effectiveStatus({ final_status: "no_checkout", override_status: "present" })).toBe("present");
    expect(effectiveStatus({ final_status: "late", override_status: null })).toBe("late");
  });

  it("present and late count; no check-out, suspected proxy and absent do not", () => {
    expect(["present", "late"].every((s) => countsAsAttended(s as "present"))).toBe(true);
    expect(["no_checkout", "suspected_proxy", "absent"].some((s) => countsAsAttended(s as "absent"))).toBe(false);
  });

  it("ignores sessions that are still open and rounds to whole percent", () => {
    expect(attendancePct([])).toBeNull();
    expect(
      attendancePct([
        { final_status: "present", override_status: null },
        { final_status: "late", override_status: null },
        { final_status: "suspected_proxy", override_status: null },
        { final_status: null, override_status: null }, // open session
      ]),
    ).toBe(67);
  });
});
