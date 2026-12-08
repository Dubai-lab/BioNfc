"use client";

import { useState } from "react";
import { CURVE_COLORS, type CurvePoint } from "@/lib/experiments/stats";

const W = 640, H = 280;
const PAD = { top: 16, right: 112, bottom: 40, left: 44 };

const pct = (v: number) => `${Math.round(v * 100)}%`;

/**
 * Chance that a card shared n times is caught at least once: expected (configured p)
 * against the same curve at the measured per-attempt rate. Identity is never colour
 * alone: the expected line is dashed, both lines are named at their end and in the legend.
 */
export function CurveChart({ curve, p, measuredRate }: { curve: CurvePoint[]; p: number; measuredRate: number | null }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = curve.length;
  const x = (i: number) => PAD.left + (i / Math.max(1, n - 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - v) * (H - PAD.top - PAD.bottom);
  const path = (vals: number[]) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");

  const expected = curve.map((c) => c.expected);
  const measured = measuredRate === null ? null : curve.map((c) => c.measured ?? 0);
  const expName = `Expected, p = ${Math.round(p * 100)}%`;
  const meaName = measuredRate === null ? null : `Measured, ${(measuredRate * 100).toFixed(1)}%`;

  // end labels: keep them at least 14px apart
  let ey = y(expected[n - 1]) + 4;
  let my = measured ? y(measured[n - 1]) + 4 : 0;
  if (measured && Math.abs(ey - my) < 14) {
    if (ey <= my) { ey -= (14 - (my - ey)) / 2; my = ey + 14; } else { my -= (14 - (ey - my)) / 2; ey = my + 14; }
  }

  const h = hover === null ? null : curve[hover];

  return (
    <div className="max-w-3xl">
      <div className="mb-2 flex flex-wrap gap-x-5 gap-y-1 px-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-2">
          <svg width="22" height="8" aria-hidden><line x1="1" y1="4" x2="21" y2="4" stroke={CURVE_COLORS.expected} strokeWidth="2" strokeDasharray="5 3" strokeLinecap="round" /></svg>
          {expName}
        </span>
        {meaName && (
          <span className="inline-flex items-center gap-2">
            <svg width="22" height="8" aria-hidden><line x1="1" y1="4" x2="21" y2="4" stroke={CURVE_COLORS.measured} strokeWidth="2" strokeLinecap="round" /></svg>
            {meaName}
          </span>
        )}
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Line chart: chance a shared card is caught after n shares. ${expName}${meaName ? `; ${meaName}` : ""}. The table below lists every value.`}>
          {[0, 0.25, 0.5, 0.75, 1].map((g) => (
            <g key={g}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(g)} y2={y(g)} className="stroke-border" strokeWidth="1" />
              <text x={PAD.left - 8} y={y(g) + 4} textAnchor="end" className="fill-muted-foreground text-[11px] nums">{pct(g)}</text>
            </g>
          ))}
          {curve.map((c, i) => (
            <text key={c.n} x={x(i)} y={H - PAD.bottom + 16} textAnchor="middle" className="fill-muted-foreground text-[11px] nums">{c.n}</text>
          ))}
          <text x={(PAD.left + W - PAD.right) / 2} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-[11px]">Times the same card is shared (n)</text>

          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} className="stroke-muted-foreground/50" strokeWidth="1" />}

          {/* measured first: when the two curves coincide, the dashed expected line stays visible on top */}
          {measured && <path d={path(measured)} fill="none" stroke={CURVE_COLORS.measured} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
          {measured?.map((v, i) => <circle key={`m${i}`} cx={x(i)} cy={y(v)} r={hover === i ? 5 : 4} fill={CURVE_COLORS.measured} className="stroke-card" strokeWidth="2" />)}
          <path d={path(expected)} fill="none" stroke={CURVE_COLORS.expected} strokeWidth="2" strokeDasharray="6 4" strokeLinecap="round" strokeLinejoin="round" />
          {expected.map((v, i) => <circle key={`e${i}`} cx={x(i)} cy={y(v)} r={hover === i ? 4 : 3} fill={CURVE_COLORS.expected} className="stroke-card" strokeWidth="1.5" />)}

          <text x={x(n - 1) + 10} y={ey} className="fill-foreground text-[11px]">Expected</text>
          {measured && <text x={x(n - 1) + 10} y={my} className="fill-foreground text-[11px]">Measured</text>}

          {/* hit targets: one full-height column per n */}
          {curve.map((c, i) => (
            <rect
              key={`h${c.n}`}
              x={x(i) - (W - PAD.left - PAD.right) / (2 * Math.max(1, n - 1))}
              y={PAD.top}
              width={(W - PAD.left - PAD.right) / Math.max(1, n - 1)}
              height={H - PAD.top - PAD.bottom}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onTouchStart={() => setHover(i)}
            />
          ))}
        </svg>
        {h && hover !== null && (
          <div
            className="pointer-events-none absolute top-2 rounded-md border border-border bg-card px-3 py-2 text-xs shadow-sm"
            style={{ left: `${(x(hover) / W) * 100}%`, transform: hover > n / 2 ? "translateX(calc(-100% - 10px))" : "translateX(10px)" }}
          >
            <p className="font-medium">Card shared {h.n} {h.n === 1 ? "time" : "times"}</p>
            <p className="mt-1 flex items-center gap-2 nums">
              <span className="inline-block h-0.5 w-3" style={{ background: CURVE_COLORS.expected }} />Expected <span className="ml-auto pl-3 font-mono">{(h.expected * 100).toFixed(1)}%</span>
            </p>
            {h.measured !== null && (
              <p className="flex items-center gap-2 nums">
                <span className="inline-block h-0.5 w-3" style={{ background: CURVE_COLORS.measured }} />Measured <span className="ml-auto pl-3 font-mono">{(h.measured * 100).toFixed(1)}%</span>
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
