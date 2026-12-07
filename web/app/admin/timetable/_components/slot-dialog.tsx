"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select } from "@/components/field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { runAction } from "@/lib/client/run-action";
import { deleteSlot, saveSlot } from "../actions";

export type SlotValues = { course_id: string; room_id: string; weekday: string; start_time: string; end_time: string; valid_from: string; valid_to: string };
export type Opt = { id: string; label: string };
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function SlotDialog({ open, onOpenChange, id, initial, courses, rooms }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  id: string | null;
  initial: SlotValues;
  courses: Opt[];
  rooms: Opt[];
}) {
  const [v, setV] = useState(initial);
  const [pending, start] = useTransition();
  const router = useRouter();
  const set = (k: keyof SlotValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });

  // a different slot was opened: start from its values
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) { setSeen(initial); setV(initial); }

  const save = () =>
    start(async () => {
      try {
        const r = await saveSlot(id, v);
        if (!r.ok) return void toast.error(r.error);
        toast.success(r.message);
        onOpenChange(false);
        router.refresh();
      } catch {
        toast.error("Could not reach the server. Try again.");
      }
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{id ? "Edit timetable slot" : "Add a timetable slot"}</DialogTitle>
          <DialogDescription>Times are Kigali time. The device opens the class only within these times.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <Field label="Course" htmlFor="course_id">
            <Select id="course_id" value={v.course_id} onChange={set("course_id")} className="h-9" required>
              <option value="">Choose…</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Day" htmlFor="weekday">
              <Select id="weekday" value={v.weekday} onChange={set("weekday")} className="h-9">
                {DAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
              </Select>
            </Field>
            <Field label="Room" htmlFor="room_id">
              <Select id="room_id" value={v.room_id} onChange={set("room_id")} className="h-9" required>
                <option value="">Choose…</option>
                {rooms.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </Select>
            </Field>
            <Field label="Starts" htmlFor="start_time"><Input id="start_time" type="time" step={300} value={v.start_time} onChange={set("start_time")} className="h-9" required /></Field>
            <Field label="Ends" htmlFor="end_time"><Input id="end_time" type="time" step={300} value={v.end_time} onChange={set("end_time")} className="h-9" required /></Field>
            <Field label="From (optional)" htmlFor="valid_from" hint="e.g. the semester start"><Input id="valid_from" type="date" value={v.valid_from} onChange={set("valid_from")} className="h-9" /></Field>
            <Field label="Until (optional)" htmlFor="valid_to"><Input id="valid_to" type="date" value={v.valid_to} onChange={set("valid_to")} className="h-9" /></Field>
          </div>
          <DialogFooter className="sm:justify-between">
            {id ? (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                disabled={pending}
                onClick={() => {
                  if (!confirm("Remove this slot from the timetable? Past sessions keep their records.")) return;
                  start(async () => { if (await runAction(() => deleteSlot(id))) { onOpenChange(false); router.refresh(); } });
                }}
              >
                Remove slot
              </Button>
            ) : <span />}
            <Button type="submit" disabled={pending}>{pending && <Loader2 className="animate-spin" />}{id ? "Save" : "Add slot"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
