import type { NavItem } from "@/components/app-nav";
import type { Role } from "@/lib/types";

/** Only pages that exist are listed; more are added phase by phase. */
export const NAV: Record<Role, NavItem[]> = {
  admin: [
    { href: "/admin", label: "Dashboard" },
    { href: "/admin/people", label: "People" },
    { href: "/admin/courses", label: "Courses" },
    { href: "/admin/timetable", label: "Timetable" },
    { href: "/admin/proxy", label: "Proxy review" },
    { href: "/admin/alerts", label: "Alerts" },
    { href: "/admin/reports", label: "Reports" },
    { href: "/admin/experiments", label: "Experiments" },
    { href: "/admin/devices", label: "Devices" },
    { href: "/admin/settings", label: "Settings" },
    { href: "/admin/audit", label: "Audit log" },
    { href: "/dev/simulator", label: "Device simulator" },
  ],
  instructor: [
    { href: "/instructor", label: "Today" },
    { href: "/instructor/courses", label: "My courses" },
    { href: "/instructor/reviews", label: "Proxy reviews" },
    { href: "/instructor/alerts", label: "Alerts" },
  ],
  student: [{ href: "/student", label: "My attendance" }],
};
