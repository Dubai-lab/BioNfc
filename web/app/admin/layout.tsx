import { AppShell } from "@/components/app-shell";
import { requireRole } from "@/lib/auth";
import { NAV } from "@/lib/nav";

export default async function Layout({ children }: LayoutProps<"/admin">) {
  const profile = await requireRole("admin");
  return <AppShell profile={profile} nav={NAV.admin}>{children}</AppShell>;
}
