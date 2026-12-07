"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { runAction } from "@/lib/client/run-action";
import type { ActionResult } from "@/lib/admin/action";

type Decision = "confirmed" | "cleared";

/**
 * Confirm or clear a suspected-proxy record with a note. `review` is passed in so the
 * instructor portal can reuse this with its own server action.
 */
export function ReviewDialog({
  student, when, current, review,
}: {
  student: string;
  when: string;
  current: Decision | "pending";
  review: (input: { decision: Decision; note: string }) => Promise<ActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();

  const submit = () => start(async () => {
    if (!decision) return;
    if (await runAction(() => review({ decision, note }))) { setOpen(false); setNote(""); setDecision(null); router.refresh(); }
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant={current === "pending" ? "default" : "ghost"}>{current === "pending" ? "Review" : "Change"}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{student}</DialogTitle>
          <DialogDescription>{when}</DialogDescription>
        </DialogHeader>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Decision</legend>
          {([
            ["confirmed", "Confirm proxy", "Someone else used this card. The class counts as absent and the card keeps being checked by fingerprint."],
            ["cleared", "Clear", "It was the card owner (injured finger, dirty sensor…). Attendance counts normally and the card flag is lifted."],
          ] as const).map(([v, label, hint]) => (
            <label key={v} className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 text-sm ${decision === v ? "border-primary bg-primary/5" : "border-border"}`}>
              <input type="radio" name="decision" value={v} checked={decision === v} onChange={() => setDecision(v)} className="mt-1 accent-[var(--primary)]" />
              <span><span className="font-medium">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
            </label>
          ))}
        </fieldset>
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">Note</span>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} placeholder="What you checked, e.g. spoke to the student and the instructor." />
          <span className="text-xs text-muted-foreground">Kept in the audit log with your name.</span>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button onClick={submit} disabled={pending || !decision || note.trim().length < 3} variant={decision === "confirmed" ? "destructive" : "default"}>
            {pending && <Loader2 className="animate-spin" />}Save decision
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
