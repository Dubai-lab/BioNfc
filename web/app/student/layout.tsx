import { AppShell } from "@/components/app-shell";
import { requireRole } from "@/lib/auth";
import { NAV } from "@/lib/nav";

export default async function Layout({ children }: LayoutProps<"/student">) {
  const profile = await requireRole("student");
  return <AppShell profile={profile} nav={NAV.student}>{children}</AppShell>;
}
