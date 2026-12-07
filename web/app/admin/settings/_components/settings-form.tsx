"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SETTING_FIELDS } from "@/lib/admin/settings-fields";
import { cn } from "@/lib/utils";
import { saveCourseSettings } from "../../courses/actions";
import { saveGlobalSettings } from "../actions";

type Values = Record<string, string>;
const GROUPS = [
  { key: "windows", title: "Class times", note: "Measured from the scheduled start of each timetable slot." },
  { key: "verify", title: "Random fingerprint verification", note: "The proxy-prevention rules. A higher rate catches shared cards sooner but slows the queue." },
  { key: "reports", title: "Reports", note: "" },
] as const;

/**
 * Global settings (every value required) or one course's overrides (blank = use the global value).
 */
export function SettingsForm(props:
  | { kind: "global"; initial: Record<string, number>; emailProxyAlerts: boolean }
  | { kind: "course"; courseId: string; initial: Record<string, number | null>; global: Record<string, number> }) {
  const toStr = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));
  const [v, setV] = useState<Values>(() => Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, toStr(props.initial[f.key])])));
  const [email, setEmail] = useState(props.kind === "global" ? props.emailProxyAlerts : false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const overrides = SETTING_FIELDS.filter((f) => v[f.key] !== "").length;

  function save(values: Values) {
    start(async () => {
      try {
        const r = props.kind === "global" ? await saveGlobalSettings({ ...values, email_proxy_alerts: email }) : await saveCourseSettings(props.courseId, values);
        if (!r.ok) return void toast.error(r.error);
        toast.success(r.message);
        router.refresh();
      } catch {
        toast.error("Could not reach the server. Try again.");
      }
    });
  }

  // the detection chance the report quotes: 1 − (1 − p)^n
  const rate = Number(v.verify_rate_pct || (props.kind === "course" ? props.global.verify_rate_pct : 0)) / 100;
  const chance = (n: number) => Math.round((1 - Math.pow(1 - rate, n)) * 100);

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(v); }} className="grid gap-8">
      {GROUPS.map((g) => (
        <fieldset key={g.key} className="grid gap-4">
          <legend className="mb-1">
            <span className="font-medium">{g.title}</span>
            {g.note && <span className="mt-0.5 block text-xs text-muted-foreground">{g.note}</span>}
          </legend>
          <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
            {SETTING_FIELDS.filter((f) => f.group === g.key).map((f) => (
              <div key={f.key} className="grid grid-cols-[1fr_auto] items-start gap-x-3 gap-y-1">
                <label htmlFor={f.key} className="text-sm font-medium">{f.label}</label>
                <div className="row-span-2 flex items-center gap-2">
                  <Input
                    id={f.key}
                    inputMode="numeric"
                    value={v[f.key]}
                    onChange={(e) => setV({ ...v, [f.key]: e.target.value.replace(/[^\d]/g, "").slice(0, 3) })}
                    placeholder={props.kind === "course" ? String(props.global[f.key]) : ""}
                    className={cn("h-9 w-20 text-right font-mono nums", props.kind === "course" && v[f.key] !== "" && "border-primary")}
                    aria-describedby={`${f.key}-hint`}
                  />
                  <span className="w-28 text-xs text-muted-foreground">{f.unit}</span>
                </div>
                <p id={`${f.key}-hint`} className="text-xs text-muted-foreground">{f.hint}</p>
              </div>
            ))}
          </div>
          {g.key === "verify" && rate > 0 && (
            <p className="text-xs text-muted-foreground">
              At {Math.round(rate * 100)}%, a card lent out 5 times is caught with {chance(5)}% probability, 10 times with {chance(10)}%.
            </p>
          )}
        </fieldset>
      ))}

      {props.kind === "global" && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} className="mt-0.5 accent-[var(--primary)]" />
          <span>
            Email the instructor about each suspected proxy
            <span className="block text-xs text-muted-foreground">Alerts always appear on the website; this adds an email (Gmail sends up to about 500 a day).</span>
          </span>
        </label>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} className="h-9">{pending && <Loader2 className="animate-spin" />}Save settings</Button>
        {props.kind === "course" && overrides > 0 && (
          <Button type="button" variant="ghost" className="h-9" disabled={pending} onClick={() => { const empty = Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, ""])); setV(empty); save(empty); }}>
            Use the global settings
          </Button>
        )}
        {props.kind === "course" && <span className="text-xs text-muted-foreground">{overrides === 0 ? "Using the global settings." : `${overrides} value${overrides === 1 ? "" : "s"} differ from the global settings.`} Leave a field empty to use the global value (shown in grey).</span>}
      </div>
    </form>
  );
}
