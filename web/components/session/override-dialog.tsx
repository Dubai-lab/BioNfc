"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Field, Select } from "@/components/field";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { runAction } from "@/lib/client/run-action";
import { overrideAction } from "@/app/_actions/session";

const OPTIONS = [
  ["present", "Present"],
  ["late", "Late"],
  ["no_checkout", "No check-out"],
  ["absent", "Absent"],
] as const;

/** Manual correction of a final status, with a reason (audit-logged). */
export function OverrideDialog({ recordId, student, recorded, current, currentReason }: {
  recordId: string; student: string; recorded: string; current: string | null; currentReason: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(current ?? "");
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();

  const save = (value: string | null) => start(async () => {
    if (await runAction(() => overrideAction(recordId, { status: value, reason }))) { setOpen(false); setReason(""); router.refresh(); }
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="ghost">Adjust</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Adjust {student}</DialogTitle>
          <DialogDescription>
            Recorded by the reader: {recorded}.{current && <> Currently adjusted{currentReason ? ` (“${currentReason}”)` : ""}.</>}
          </DialogDescription>
        </DialogHeader>
        <Field label="Count this class as" htmlFor="ovr">
          <Select id="ovr" value={status} onChange={(e) => setStatus(e.target.value)} className="h-9">
            <option value="" disabled>Choose…</option>
            {OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
        <Field label="Reason" htmlFor="ovr-reason" hint="Kept in the audit log with your name.">
          <Textarea id="ovr-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. left early with permission (clinic)" />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          {current && <Button variant="ghost" disabled={pending || reason.trim().length < 3} onClick={() => save(null)}>Remove adjustment</Button>}
          <Button disabled={pending || !status || reason.trim().length < 3} onClick={() => save(status)}>
            {pending && <Loader2 className="animate-spin" />}Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
