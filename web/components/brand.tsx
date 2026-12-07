import Link from "next/link";
import { cn } from "@/lib/utils";

/** Wordmark: a tiny 4-row "LCD" glyph next to the name. */
export function Brand({ className, href = "/" }: { className?: string; href?: string }) {
  return (
    <Link href={href} className={cn("inline-flex items-center gap-2.5 text-foreground", className)}>
      <span aria-hidden className="grid h-6 w-7 grid-rows-4 gap-[2px] rounded-[3px] bg-primary p-[4px]">
        <span className="rounded-[1px] bg-primary-foreground/90" />
        <span className="w-3/4 rounded-[1px] bg-primary-foreground/60" />
        <span className="w-1/2 rounded-[1px] bg-primary-foreground/60" />
        <span className="w-2/3 rounded-[1px] bg-primary-foreground/40" />
      </span>
      <span className="font-serif text-[1.15rem] font-semibold tracking-tight">BioFRID</span>
    </Link>
  );
}
