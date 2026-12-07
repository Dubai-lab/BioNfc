import { cn } from "@/lib/utils";

/** A 20×4 character LCD (HD44780 + I2C backpack look). Lines longer than 20 chars are cut, like the real thing. */
export function Lcd({ lines, className, dim }: { lines: string[]; className?: string; dim?: boolean }) {
  const rows = [0, 1, 2, 3].map((i) => (lines[i] ?? "").slice(0, 20).padEnd(20, " "));
  return (
    <div
      className={cn(
        "rounded-[4px] border-[6px] border-[#26301a] bg-lcd-bg px-3 py-2.5 shadow-[inset_0_0_18px_rgba(0,0,0,0.25)]",
        className,
      )}
      role="img"
      aria-label={rows.map((r) => r.trim()).filter(Boolean).join(". ")}
    >
      {rows.map((row, i) => (
        <div
          key={i}
          className={cn(
            "font-mono text-[13px] leading-[1.55] tracking-[0.14em] whitespace-pre text-lcd-ink sm:text-[15px]",
            dim && "opacity-60",
          )}
        >
          {row}
        </div>
      ))}
    </div>
  );
}
