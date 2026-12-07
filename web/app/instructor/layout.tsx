import { AppShell } from "@/components/app-shell";
import { requireRole } from "@/lib/auth";
import { NAV } from "@/lib/nav";

export default async function Layout({ children }: LayoutProps<"/instructor">) {
  const profile = await requireRole("instructor");
  return <AppShell profile={profile} nav={NAV.instructor}>{children}</AppShell>;
}
