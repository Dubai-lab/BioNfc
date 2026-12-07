"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select } from "@/components/field";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { createCourse, updateCourse } from "../actions";

export type CourseValues = { code: string; name: string; instructor_id: string; active: boolean };
type Instructor = { id: string; full_name: string; staff_number: string };

export function CourseForm({ id, initial, instructors, onDone }: { id?: string; initial: CourseValues; instructors: Instructor[]; onDone?: (id: string) => void }) {
  const [v, setV] = useState(initial);
  const [pending, start] = useTransition();
  const router = useRouter();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      try {
        const r = id ? await updateCourse(id, v) : await createCourse(v);
        if (!r.ok) return void toast.error(r.error);
        toast.success(r.message ?? "Saved.");
        router.refresh();
        onDone?.(id ?? (r.data as { id: string }).id);
      } catch {
        toast.error("Could not reach the server. Try again.");
      }
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <div className="grid gap-5 sm:grid-cols-[8rem_1fr]">
        <Field label="Code" htmlFor="code" hint="Typed on the keypad">
          <Input id="code" inputMode="numeric" value={v.code} onChange={(e) => setV({ ...v, code: e.target.value.replace(/\D/g, "").slice(0, 6) })} placeholder="101" className="h-9 font-mono" required />
        </Field>
        <Field label="Name" htmlFor="name" hint="Shown on the LCD in capitals, e.g. ENGLISH 101">
          <Input id="name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="English" className="h-9" required />
        </Field>
      </div>
      <Field label="Instructor" htmlFor="instructor" hint="Only this instructor (or an admin) can open and close its classes.">
        <Select id="instructor" value={v.instructor_id} onChange={(e) => setV({ ...v, instructor_id: e.target.value })} className="h-9">
          <option value="">No instructor yet</option>
          {instructors.map((i) => <option key={i.id} value={i.id}>{i.full_name} ({i.staff_number})</option>)}
        </Select>
      </Field>
      {id && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} className="accent-[var(--primary)]" />
          Active (inactive courses disappear from the devices and the timetable)
        </label>
      )}
      <div>
        <Button type="submit" disabled={pending} className="h-9">{pending && <Loader2 className="animate-spin" />}{id ? "Save changes" : "Create course"}</Button>
      </div>
    </form>
  );
}

export function NewCourseButton({ instructors }: { instructors: Instructor[] }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button>New course</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New course</DialogTitle>
          <DialogDescription>Then enroll students and add it to the timetable.</DialogDescription>
        </DialogHeader>
        <CourseForm
          initial={{ code: "", name: "", instructor_id: "", active: true }}
          instructors={instructors}
          onDone={(id) => { setOpen(false); router.push(`/admin/courses/${id}`); }}
        />
      </DialogContent>
    </Dialog>
  );
}
