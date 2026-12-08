"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, Select } from "@/components/field";
import { startExperiment } from "../actions";

export type OpenSession = { id: string; label: string };

export function StartExperimentForm({ defaultRate, sessions }: { defaultRate: number; sessions: OpenSession[] }) {
  const [v, setV] = useState({ name: "", session_id: "", verify_rate_pct: String(defaultRate), notes: "" });
  const [pending, start] = useTransition();
  const router = useRouter();
  const rate = Number(v.verify_rate_pct);
  const expected = Number.isFinite(rate) && rate >= 0 && rate <= 100
    ? [1, 5, 10].map((n) => `${n}: ${Math.round((1 - Math.pow(1 - rate / 100, n)) * 100)}%`).join(" · ")
    : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      try {
        const r = await startExperiment(v);
        if (!r.ok) return void toast.error(r.error);
        toast.success(r.message ?? "Started.");
        router.push(`/admin/experiments/${r.data!.id}`);
      } catch {
        toast.error("Could not reach the server. Try again.");
      }
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-5 p-4">
      <div className="grid gap-5 sm:grid-cols-[1fr_10rem]">
        <Field label="Name" htmlFor="exp-name" hint="Shown on the results and in the PDF">
          <Input id="exp-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Shared-card test, Room B" className="h-9" required />
        </Field>
        <Field label="Verification rate" htmlFor="exp-rate" hint="% of card taps">
          <Input id="exp-rate" type="number" min={0} max={100} step={1} value={v.verify_rate_pct} onChange={(e) => setV({ ...v, verify_rate_pct: e.target.value })} className="h-9 font-mono" required />
        </Field>
      </div>
      {expected && <p className="-mt-2 text-xs text-muted-foreground">Expected chance a card shared n times is caught, n = {expected}</p>}
      <Field label="Class" htmlFor="exp-session" hint="Only scans in this class are tagged. Classes appear here once the instructor has opened them.">
        <Select id="exp-session" value={v.session_id} onChange={(e) => setV({ ...v, session_id: e.target.value })} className="h-9">
          <option value="">Every class while the run is active</option>
          {sessions.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </Select>
      </Field>
      <Field label="Notes" htmlFor="exp-notes" hint="Optional: volunteers, set-up, anything the report should mention">
        <Textarea id="exp-notes" value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} rows={2} />
      </Field>
      <div>
        <Button type="submit" disabled={pending} className="h-9">{pending && <Loader2 className="animate-spin" />}Start experiment</Button>
      </div>
    </form>
  );
}
