"use client";

import { useEffect, useRef } from "react";
import { Lcd } from "@/components/lcd";
import { cn } from "@/lib/utils";
import type { DeviceSim, SimState } from "./device";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

/** Short beeps like the 5 V active buzzer (about 2.4 kHz). Off unless the operator enables sound. */
function useBuzzer(beep: SimState["beep"], sound: boolean) {
  const ctx = useRef<AudioContext | null>(null);
  const last = useRef(beep.seq);
  useEffect(() => {
    if (beep.seq === last.current) return;
    last.current = beep.seq;
    if (!sound || beep.n === 0) return;
    ctx.current ??= new AudioContext();
    const ac = ctx.current;
    for (let i = 0; i < beep.n; i++) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.frequency.value = 2400;
      gain.gain.value = 0.04;
      osc.connect(gain).connect(ac.destination);
      const t = ac.currentTime + i * 0.18;
      osc.start(t);
      osc.stop(t + 0.09);
    }
  }, [beep, sound]);
}

function Led({ color, on, blink, label }: { color: "green" | "red"; on: boolean; blink?: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <span
        aria-hidden
        className={cn(
          "size-3.5 rounded-full border border-black/40",
          color === "green" ? (on ? "bg-[#3ddc6f] shadow-[0_0_10px_2px_rgba(61,220,111,0.7)]" : "bg-[#1f3b27]") : on ? "bg-[#ff4b3e] shadow-[0_0_10px_2px_rgba(255,75,62,0.7)]" : "bg-[#43201d]",
          blink && "sim-blink",
        )}
      />
      <span className="font-mono text-[10px] tracking-widest text-neutral-400 uppercase">{label}</span>
    </div>
  );
}

export function DeviceFace({ sim, state, lines, sound }: { sim: DeviceSim; state: SimState; lines: string[]; sound: boolean }) {
  useBuzzer(state.beep, sound);
  const led = state.led;
  const ledText = led === "blink" ? "green LED blinking" : led === "none" ? "LEDs off" : `${led} LED on`;

  return (
    <div className="w-full max-w-[25rem] rounded-xl border border-black/50 bg-[#2b2e2c] p-4 shadow-[0_1px_0_rgba(255,255,255,0.06)_inset,0_12px_30px_-12px_rgba(0,0,0,0.45)]">
      <div className="mb-3 flex items-center justify-between">
        <span className="font-mono text-[10px] tracking-[0.2em] text-neutral-400 uppercase">{state.config?.device.name ?? "Device"}</span>
        <span className="font-mono text-[10px] tracking-widest text-neutral-500">ESP32 · AS608 · RC522</span>
      </div>

      <Lcd lines={lines} />

      <div className="mt-4 flex items-center justify-between" aria-live="polite">
        <div className="flex gap-5">
          <Led color="green" on={led === "green" || led === "blink"} blink={led === "blink"} label="OK" />
          <Led color="red" on={led === "red"} label="Err" />
        </div>
        <span className="sr-only">{ledText}</span>
        <span key={state.beep.seq} className={cn("font-mono text-[11px] tracking-widest text-amber-300", state.beep.seq > 0 && state.beep.n > 0 ? "sim-beep" : "opacity-0")}>
          BEEP{state.beep.n === 2 ? " ×2" : ""}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2 rounded-md bg-[#1d1f1e] p-2.5" role="group" aria-label="Keypad">
        {KEYS.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => void sim.key(k)}
            className="h-11 rounded-[5px] border border-black/60 bg-[#e9e6dc] font-mono text-lg text-neutral-800 shadow-[0_2px_0_#9c988c] transition-transform active:translate-y-[2px] active:shadow-none"
          >
            {k}
          </button>
        ))}
      </div>
      <p className="mt-2 text-center font-mono text-[10px] text-neutral-500">* menu / cancel · # OK</p>
    </div>
  );
}
