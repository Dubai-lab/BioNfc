"use client";

import { useEffect, useState } from "react";
import { Lcd } from "@/components/lcd";
import { cn } from "@/lib/utils";

type Led = "green" | "red" | "blink" | "none";

const SCREENS: { lines: string[]; led: Led; caption: string }[] = [
  { lines: ["ENGLISH 101", "Tap card or finger", "", "08:02     Room B"], led: "none", caption: "Waiting for the next student" },
  { lines: ["ENGLISH 101", "Jean MUGISHA", "Checked in 08:03", "On time"], led: "green", caption: "Card tap, no check this time" },
  { lines: ["Verify identity", "Place finger:", "Aline U.", "          8s"], led: "blink", caption: "Random check: the reader asks for a finger" },
  { lines: ["Not verified", "Reported to", "instructor", ""], led: "red", caption: "The finger didn't belong to the card owner" },
];

export function DeviceMock() {
  const [i, setI] = useState(0);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % SCREENS.length), 3200);
    return () => clearInterval(t);
  }, []);

  const s = SCREENS[i];
  return (
    <figure className="w-full max-w-[420px]">
      <div className="rounded-xl bg-[#2b2a27] p-4 shadow-[0_1px_0_#ffffff14_inset,0_20px_40px_-20px_#1c191766] sm:p-5">
        <div className="mb-3 flex items-center justify-between px-0.5">
          <span className="font-mono text-[10px] tracking-[0.2em] text-[#a8a29e] uppercase">Room B · device 01</span>
          <span className="flex items-center gap-2">
            <Dot on={s.led === "green" || s.led === "blink"} pulse={s.led === "blink"} color="bg-[#4ade80]" />
            <Dot on={s.led === "red"} color="bg-[#f87171]" />
          </span>
        </div>
        <Lcd lines={s.lines} />
        <div className="mt-4 grid grid-cols-[1fr_auto] items-end gap-4">
          <div className="grid grid-cols-3 gap-1.5" aria-hidden>
            {["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"].map((k) => (
              <span
                key={k}
                className="grid h-7 place-items-center rounded-[3px] bg-[#3a3935] font-mono text-[11px] text-[#d6d3d1]"
              >
                {k}
              </span>
            ))}
          </div>
          <div className="grid gap-2 text-center" aria-hidden>
            <span className="grid size-16 place-items-center rounded-full border border-[#4a4944] bg-[#1f1e1c]">
              <span className="size-9 rounded-full border-2 border-dashed border-[#5c5a55]" />
            </span>
            <span className="font-mono text-[9px] tracking-[0.18em] text-[#8a8580] uppercase">finger</span>
          </div>
        </div>
      </div>
      <figcaption className="mt-3 flex items-center gap-3 text-sm text-muted-foreground">
        <span className="font-mono text-xs nums">{String(i + 1).padStart(2, "0")}/04</span>
        <span aria-live="polite">{s.caption}</span>
      </figcaption>
    </figure>
  );
}

function Dot({ on, color, pulse }: { on: boolean; color: string; pulse?: boolean }) {
  return (
    <span
      className={cn(
        "size-2.5 rounded-full transition-opacity duration-300",
        on ? color : "bg-[#4a4944]",
        pulse && on && "animate-pulse",
      )}
    />
  );
}
