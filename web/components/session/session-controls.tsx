"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmButton } from "@/components/confirm-button";
import { runAction } from "@/lib/client/run-action";
import { closeSessionAction, setCheckoutAction, setHighSecurityAction } from "@/app/_actions/session";

/** Web fallback for the reader's "*" menu. Each change is audit-logged as made on the website. */
export function SessionControls(props: {
  sessionId: string;
  label: string;
  checkoutFrom: string; // "HH:MM" Kigali, current value
  minTime: string;
  maxTime: string;
  highSecurity: boolean;
  missing: number;
  notCheckedOut: number;
}) {
  const [time, setTime] = useState(props.checkoutFrom);
  const [pending, start] = useTransition();
  const router = useRouter();
  const done = (ok: boolean) => { if (ok) router.refresh(); return ok; };

  return (
    <div className="divide-y divide-border/70">
      <form
        className="grid gap-2 px-4 py-3.5"
        onSubmit={(e) => { e.preventDefault(); start(async () => { done(await runAction(() => setCheckoutAction(props.sessionId, time))); }); }}
      >
        <label htmlFor="checkout" className="text-sm font-medium">Check-out opens at</label>
        <div className="flex items-center gap-2">
          <Input id="checkout" type="time" value={time} min={props.minTime} max={props.maxTime} onChange={(e) => setTime(e.target.value)} className="h-9 w-32 font-mono" />
          <Button type="submit" size="sm" variant="outline" disabled={pending || !time || time === props.checkoutFrom}>
            {pending && <Loader2 className="animate-spin" />}Set
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Same as <span className="font-mono">*</span> + finger + time on the reader. Between {props.minTime} and {props.maxTime}.</p>
      </form>

      <div className="flex items-start justify-between gap-4 px-4 py-3.5">
        <div>
          <p className="text-sm font-medium">High security</p>
          <p className="text-xs text-muted-foreground">{props.highSecurity ? "On: every card tap asks for a fingerprint." : "Off: random checks at the normal rate."}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={props.highSecurity}
          aria-label="High security"
          disabled={pending}
          onClick={() => start(async () => { done(await runAction(() => setHighSecurityAction(props.sessionId, !props.highSecurity))); })}
          className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-50 ${props.highSecurity ? "border-primary bg-primary" : "border-border bg-muted"}`}
        >
          <span className={`absolute top-0.5 size-[18px] rounded-full bg-card shadow-sm transition-all ${props.highSecurity ? "left-[22px]" : "left-0.5"}`} />
        </button>
      </div>

      <div className="px-4 py-3.5">
        <ConfirmButton
          variant="outline"
          size="sm"
          destructive
          title={`Close ${props.label} now?`}
          description={
            <div className="space-y-2">
              <p>Use this when the reader is not working. Closing on the reader with your fingerprint is the normal way.</p>
              <p>
                Final statuses are worked out now: {props.missing} student{props.missing === 1 ? "" : "s"} not checked in will be absent
                {props.notCheckedOut > 0 && <>, and {props.notCheckedOut} checked in but not out will be marked no check-out</>}.
                Students can still check out during the grace period.
              </p>
            </div>
          }
          confirmLabel="Close class"
          onConfirm={() => runAction(() => closeSessionAction(props.sessionId)).then(done)}
        >
          Close class from the website
        </ConfirmButton>
      </div>
    </div>
  );
}
