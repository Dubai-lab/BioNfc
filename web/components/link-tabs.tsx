import Link from "next/link";
import { cn } from "@/lib/utils";

/** Tabs that are plain links (the choice lives in the URL, so it survives refresh and can be shared). */
export function LinkTabs({ tabs, className }: { tabs: { href: string; label: React.ReactNode; active: boolean }[]; className?: string }) {
  return (
    <nav className={cn("flex gap-6 border-b border-border text-sm", className)}>
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={t.active ? "page" : undefined}
          className={cn("-mb-px border-b-2 pb-2.5 transition-colors", t.active ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** A small outlined label: "Disabled", "Temporary password", "No card"… */
export function Tag({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "ok" | "late" | "proxy" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-[4px] border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap",
        tone === "muted" && "border-border text-muted-foreground",
        tone === "ok" && "border-ok/35 bg-ok/8 text-ok",
        tone === "late" && "border-late/35 bg-late/8 text-late",
        tone === "proxy" && "border-proxy/35 bg-proxy/8 text-proxy",
      )}
    >
      {children}
    </span>
  );
}
