import { cn } from "@/lib/utils";

/** Plain figure + label. Deliberately no icons or coloured tiles. */
export function Stat({ label, value, note, tone }: { label: string; value: React.ReactNode; note?: React.ReactNode; tone?: "proxy" | "late" | "ok" }) {
  return (
    <div className="border-t border-border pt-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-1 font-serif text-3xl font-semibold nums", tone === "proxy" && "text-proxy", tone === "late" && "text-late", tone === "ok" && "text-ok")}>
        {value}
      </p>
      {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

export function Panel({ title, action, children, className }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("min-w-0 rounded-md border border-border bg-card", className)}>
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 className="text-sm font-medium">{title}</h2>
        {action}
      </div>
      <div>{children}</div>
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}
