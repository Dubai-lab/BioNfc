import Link from "next/link";
import { Brand } from "@/components/brand";
import { AppNav, type NavItem } from "@/components/app-nav";
import { MobileNav } from "@/components/mobile-nav";
import { AuthListener } from "@/components/auth-listener";
import { UserMenu } from "@/components/user-menu";
import type { Profile, Role } from "@/lib/types";

const ROLE_LABEL: Record<Role, string> = { admin: "Administrator", instructor: "Instructor", student: "Student" };

export function AppShell({ profile, nav, children }: { profile: Profile; nav: NavItem[]; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh">
      <AuthListener />
      <div className="hidden w-60 shrink-0 border-r border-sidebar-border bg-sidebar lg:block">
      <aside className="sticky top-0 flex h-dvh flex-col px-3 py-5">
        <div className="px-3 pb-6">
          <Brand href={nav[0]?.href ?? "/"} />
        </div>
        <p className="px-3 pb-2 font-mono text-[10px] tracking-[0.16em] text-muted-foreground uppercase">
          {ROLE_LABEL[profile.role]}
        </p>
        <AppNav items={nav} />
        <div className="mt-auto px-3 text-xs text-muted-foreground">
          Times shown in Kigali (CAT)
        </div>
      </aside>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-border bg-background/90 px-4 backdrop-blur sm:px-6">
          <MobileNav items={nav} />
          <Link href={nav[0]?.href ?? "/"} className="lg:hidden"><span className="font-serif font-semibold">BioFRID</span></Link>
          <div className="ml-auto">
            <UserMenu name={profile.full_name} email={profile.email} role={ROLE_LABEL[profile.role]} />
          </div>
        </header>
        <main className="flex-1 px-4 py-8 sm:px-8">{children}</main>
      </div>
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="font-serif text-[1.9rem] leading-tight font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  );
}
