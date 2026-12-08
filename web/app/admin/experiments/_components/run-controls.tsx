"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/confirm-button";
import { Field, Select } from "@/components/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { ActionResult } from "@/lib/admin/action";
import { deletePlannedTap, endExperiment, markAttempt, planSharedTap } from "../actions";

export type Volunteer = { id: string; name: string; card: string | null };

/** Runs a server action, shows the toast, refreshes the page. Returns true on success. */
function useAction() {
  const router = useRouter();
  return async (fn: () => Promise<ActionResult<unknown>>) => {
    try {
      const r = await fn();
      if (!r.ok) { toast.error(r.error); return false; }
      toast.success(r.message ?? "Saved.");
      router.refresh();
      return true;
    } catch {
      toast.error("Could not reach the server. Try again.");
      return false;
    }
  };
}

export function EndRunButton({ id, name }: { id: string; name: string }) {
  const run = useAction();
  return (
    <ConfirmButton
      title="End this experiment?"
      description={<p>Scans stop being tagged with &ldquo;{name}&rdquo; and card taps go back to the normal verification rate. The results stay.</p>}
      confirmLabel="End experiment"
      onConfirm={() => run(() => endExperiment(id))}
      size="default"
    >
      End experiment
    </ConfirmButton>
  );
}

/** "The next tap of A's card is by B": the admin plans it, B taps, the server links the two. */
export function PlanSharedTap({ runId, people }: { runId: string; people: Volunteer[] }) {
  const [owner, setOwner] = useState("");
  const [actual, setActual] = useState("");
  const [pending, start] = useTransition();
  const run = useAction();
  const card = people.find((p) => p.id === owner)?.card ?? "";

  return (
    <form
      className="grid gap-4 p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          if (await run(() => planSharedTap({ run_id: runId, card_uid: card, actual_person_id: actual }))) { setOwner(""); setActual(""); }
        });
      }}
    >
      <Field label="Card of" htmlFor="plan-owner">
        <Select id="plan-owner" value={owner} onChange={(e) => setOwner(e.target.value)} className="h-9" required>
          <option value="">Choose the card owner</option>
          {people.filter((p) => p.card).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.card})</option>)}
        </Select>
      </Field>
      <Field label="Tapped by" htmlFor="plan-actual">
        <Select id="plan-actual" value={actual} onChange={(e) => setActual(e.target.value)} className="h-9" required>
          <option value="">Choose who borrows it</option>
          {people.filter((p) => p.id !== owner).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </Field>
      <Button type="submit" disabled={pending || !card || !actual} className="h-9">{pending && <Loader2 className="animate-spin" />}Plan the tap</Button>
    </form>
  );
}

export function RemovePlanned({ id }: { id: string }) {
  const run = useAction();
  return (
    <ConfirmButton title="Remove this planned tap?" description={<p>It never happened, so nothing else changes.</p>} confirmLabel="Remove" onConfirm={() => run(() => deletePlannedTap(id))} variant="ghost">
      Remove
    </ConfirmButton>
  );
}

/** Correct an attempt after the fact: who really tapped the card (noted on paper during the test). */
export function MarkAttempt({ id, shared, ownerId, people, note }: { id: string; shared: boolean; ownerId: string | null; people: Volunteer[]; note: string | null }) {
  const [open, setOpen] = useState(false);
  const [actual, setActual] = useState("");
  const [text, setText] = useState(note ?? "");
  const [pending, start] = useTransition();
  const run = useAction();

  if (shared) {
    return (
      <ConfirmButton
        title="Mark as the owner's own tap?"
        description={<p>The attempt stops counting as a borrowed card. This is recorded in the audit log.</p>}
        confirmLabel="Mark as own tap"
        onConfirm={() => run(() => markAttempt({ id, shared: false, actual_person_id: null, note: "" }))}
        variant="ghost"
      >
        Not shared
      </ConfirmButton>
    );
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="ghost" size="sm">Shared…</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark as a borrowed card</DialogTitle>
          <DialogDescription>Use this when the shared tap was noted on paper (card and time) instead of planned here.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field label="Who actually tapped it" htmlFor={`mark-${id}`}>
            <Select id={`mark-${id}`} value={actual} onChange={(e) => setActual(e.target.value)} className="h-9">
              <option value="">Choose a person</option>
              {people.filter((p) => p.id !== ownerId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Note" htmlFor={`note-${id}`} hint="Optional">
            <Input id={`note-${id}`} value={text} onChange={(e) => setText(e.target.value)} className="h-9" maxLength={200} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button
            disabled={pending || !actual}
            onClick={() => start(async () => { if (await run(() => markAttempt({ id, shared: true, actual_person_id: actual, note: text }))) setOpen(false); })}
          >
            {pending && <Loader2 className="animate-spin" />}Mark shared
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
