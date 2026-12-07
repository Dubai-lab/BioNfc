import { AppShell } from "@/components/app-shell";
import { requireRole } from "@/lib/auth";
import { NAV } from "@/lib/nav";

/** /dev/* tools are for admins only. */
export default async function Layout({ children }: LayoutProps<"/dev">) {
  const profile = await requireRole("admin");
  return <AppShell profile={profile} nav={NAV.admin}>{children}</AppShell>;
}
