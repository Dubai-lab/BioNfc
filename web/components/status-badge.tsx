import { cn } from "@/lib/utils";
import { STATUS_LABEL, type FinalStatus } from "@/lib/attendance/status";

const STYLE: Record<FinalStatus, string> = {
  present: "text-ok border-ok/30 bg-ok/8",
  late: "text-late border-late/30 bg-late/8",
  no_checkout: "text-muted-foreground border-border bg-muted",
  suspected_proxy: "text-proxy border-proxy/35 bg-proxy/8",
  absent: "text-muted-foreground border-border bg-transparent",
};

export function StatusBadge({ status, className }: { status: FinalStatus; className?: string }) {
  return (
    <span className={cn("inline-flex items-center rounded-[4px] border px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", STYLE[status], className)}>
      {STATUS_LABEL[status]}
    </span>
  );
}

const SESSION_STYLE = {
  not_started: "text-muted-foreground border-border",
  open: "text-ok border-ok/40 bg-ok/8",
  closed: "text-foreground border-border bg-muted",
  late: "text-late border-late/40 bg-late/8",
} as const;

export function SessionBadge({ state, children }: { state: keyof typeof SESSION_STYLE; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", SESSION_STYLE[state])}>
      {state === "open" && <span className="size-1.5 animate-pulse rounded-full bg-ok" />}
      {children}
    </span>
  );
}
