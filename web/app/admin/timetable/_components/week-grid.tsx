"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SlotDialog, type Opt, type SlotValues } from "./slot-dialog";

export type GridSlot = {
  id: string; course_id: string; room_id: string; weekday: number; start: string; end: string;
  valid_from: string | null; valid_to: string | null; code: string; name: string; instructor: string | null; room: string; active: boolean;
};

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HOUR_PX = 52;
const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** A muted, distinct tint per course code (no rainbow; same hue family as the theme). */
const tint = (code: string) => {
  const hues = [150, 190, 35, 210, 95, 330, 260];
  const h = hues[[...code].reduce((a, c) => a + c.charCodeAt(0), 0) % hues.length];
  return { background: `oklch(0.95 0.035 ${h})`, borderColor: `oklch(0.62 0.07 ${h})` };
};

export function WeekGrid({ slots, courses, rooms, roomId, presetCourse }: { slots: GridSlot[]; courses: Opt[]; rooms: Opt[]; roomId: string | null; presetCourse: string | null }) {
  const blank: SlotValues = { course_id: presetCourse ?? "", room_id: roomId ?? rooms[0]?.id ?? "", weekday: "1", start_time: "08:00", end_time: "10:00", valid_from: "", valid_to: "" };
  const [dialog, setDialog] = useState<{ id: string | null; values: SlotValues } | null>(presetCourse ? { id: null, values: blank } : null);

  const days = slots.some((s) => s.weekday === 7) ? 7 : 6;
  const first = Math.min(7, ...slots.map((s) => Math.floor(min(s.start) / 60)));
  const last = Math.max(18, ...slots.map((s) => Math.ceil(min(s.end) / 60)));
  const hours = Array.from({ length: last - first }, (_, i) => first + i);

  const edit = (s: GridSlot) =>
    setDialog({ id: s.id, values: { course_id: s.course_id, room_id: s.room_id, weekday: String(s.weekday), start_time: s.start, end_time: s.end, valid_from: s.valid_from ?? "", valid_to: s.valid_to ?? "" } });

  const block = (s: GridSlot, compact = false) => (
    <button
      key={s.id}
      type="button"
      onClick={() => edit(s)}
      style={tint(s.code)}
      className={cn("w-full overflow-hidden rounded-[5px] border-l-[3px] px-2 py-1 text-left text-xs leading-snug transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring", !s.active && "opacity-50", !compact && "absolute inset-x-1")}
    >
      <span className="font-mono nums">{s.start}–{s.end}</span>
      <span className="block font-medium text-foreground">{s.code} {s.name}</span>
      <span className="block truncate text-muted-foreground">{s.instructor ?? "No instructor"}{roomId ? "" : ` · ${s.room}`}</span>
      {(s.valid_from || s.valid_to) && <span className="block truncate text-muted-foreground">{s.valid_from ?? "…"} → {s.valid_to ?? "…"}</span>}
    </button>
  );

  return (
    <>
      <div className="mb-3 flex justify-end">
        <Button onClick={() => setDialog({ id: null, values: blank })} disabled={rooms.length === 0 || courses.length === 0}>Add slot</Button>
      </div>

      {/* desktop: the week as a grid */}
      <div className="hidden overflow-x-auto rounded-md border border-border bg-card md:block">
        <div className="grid min-w-[720px]" style={{ gridTemplateColumns: `3.5rem repeat(${days}, minmax(0, 1fr))` }}>
          <div className="border-b border-border" />
          {DAYS.slice(0, days).map((d) => <div key={d} className="border-b border-l border-border px-2 py-2 text-xs font-medium">{d}</div>)}
          <div className="relative" style={{ height: hours.length * HOUR_PX }}>
            {hours.map((h, i) => (
              <span key={h} className="absolute right-2 -translate-y-1/2 font-mono text-[10px] text-muted-foreground nums" style={{ top: i * HOUR_PX }}>{i === 0 ? "" : `${String(h).padStart(2, "0")}:00`}</span>
            ))}
          </div>
          {Array.from({ length: days }, (_, d) => (
            <div
              key={d}
              className="relative border-l border-border"
              style={{ height: hours.length * HOUR_PX, backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX - 1}px, var(--border) ${HOUR_PX - 1}px, var(--border) ${HOUR_PX}px)` }}
            >
              {slots.filter((s) => s.weekday === d + 1).map((s) => (
                <div key={s.id} className="absolute inset-x-0" style={{ top: ((min(s.start) - first * 60) / 60) * HOUR_PX + 1, height: ((min(s.end) - min(s.start)) / 60) * HOUR_PX - 2 }}>
                  <div className="relative h-full">{block(s)}</div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* phone: a list per day */}
      <div className="grid gap-4 md:hidden">
        {DAYS.slice(0, days).map((d, i) => {
          const list = slots.filter((s) => s.weekday === i + 1);
          return (
            <section key={d}>
              <h3 className="mb-1.5 text-sm font-medium">{d}</h3>
              {list.length === 0 ? <p className="text-xs text-muted-foreground">No classes</p> : <div className="grid gap-1.5">{list.map((s) => block(s, true))}</div>}
            </section>
          );
        })}
      </div>

      {dialog && (
        <SlotDialog open onOpenChange={(o) => !o && setDialog(null)} id={dialog.id} initial={dialog.values} courses={courses} rooms={rooms} />
      )}
    </>
  );
}
