import type { NavItem } from "@/components/app-nav";
import type { Role } from "@/lib/types";

/** Only pages that exist are listed; more are added phase by phase. */
export const NAV: Record<Role, NavItem[]> = {
  admin: [
    { href: "/admin", label: "Dashboard" },
    { href: "/dev/simulator", label: "Device simulator" },
  ],
  instructor: [{ href: "/instructor", label: "Today" }],
  student: [{ href: "/student", label: "My attendance" }],
};
