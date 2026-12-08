"use client";

import { useState } from "react";
import { formatInTimeZone } from "date-fns-tz";
import { toast } from "sonner";
import { planSharedTap } from "@/app/admin/experiments/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, Empty } from "@/components/stat";
import { Select } from "@/components/field";
import { kigaliDate, kigaliToUtc, kigaliWeekday, TZ } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { DeviceSim, LogEntry, SimState } from "./device";

const ROLE = { admin: "Admin", instructor: "Instructor", student: "Student" } as const;
const WEEKDAY = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// ------------------------------------------------------------------------------------------- people

export function PeoplePanel({ sim, state }: { sim: DeviceSim; state: SimState }) {
  const [uid, setUid] = useState("");
  const sc = state.screen;
  const verifying = sc.kind === "verify";
  const roster = state.config?.roster ?? [];
  const busy = sc.kind === "busy" || sc.kind === "boot";
  const experiment = state.config?.experiment ?? null;
  // experiment mode: the next card tap is made by someone else (a borrowed card)
  const [borrower, setBorrower] = useState("");
  const [tappedBy, setTappedBy] = useState<string | null>(null);

  async function tap(ownerId: string, uid: string) {
    const by = borrower && borrower !== ownerId ? borrower : null;
    if (by && experiment) {
      try {
        const r = await planSharedTap({ run_id: experiment.id, card_uid: uid, actual_person_id: by });
        if (!r.ok) return void toast.error(r.error);
      } catch {
        return void toast.error("Could not record the borrowed card. Try again.");
      }
    }
    setTappedBy(by);
    setBorrower("");
    await sim.tapCard(uid);
  }

  return (
    <Panel
      title={verifying ? "Whose finger is placed?" : "People at the reader"}
      action={<span className="text-xs text-muted-foreground">{roster.length} on this device</span>}
    >
      {verifying && (
        <div className="border-b border-border bg-[color-mix(in_oklch,var(--late),transparent_90%)] px-4 py-3 text-sm">
          The device asks for <strong>{sc.name}</strong>&apos;s finger. Pick the card owner for an honest check-in, anyone else to
          play a borrowed card, or:
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => void sim.finger(null)}>Finger not in sensor</Button>
            <Button size="sm" variant="outline" onClick={() => void sim.noFinger()}>No finger (time out)</Button>
          </div>
        </div>
      )}
      {experiment && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3 text-sm">
          <label htmlFor="sim-borrower" className="text-muted-foreground">Experiment: the next card tap is by</label>
          <Select id="sim-borrower" value={borrower} onChange={(e) => setBorrower(e.target.value)} className="h-8 w-auto min-w-44">
            <option value="">the card owner</option>
            {roster.map((p) => <option key={p.person_id} value={p.person_id}>{p.name_lcd}{p.role === "student" ? "" : ` (${ROLE[p.role].toLowerCase()})`}</option>)}
          </Select>
          {borrower && <span className="text-xs text-muted-foreground">Then press Tap card on someone else&apos;s row.</span>}
        </div>
      )}
      {roster.length === 0 ? (
        <Empty>No roster yet. The device downloads it from /config when it is online.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="px-4 py-2 font-normal">Person</th>
                <th className="hidden px-2 py-2 font-normal sm:table-cell">Card</th>
                <th className="hidden px-2 py-2 font-normal sm:table-cell">Slot</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {roster.map((p) => {
                const owner = verifying && sc.ownerId === p.person_id;
                const holder = verifying && tappedBy === p.person_id;
                return (
                  <tr key={p.person_id} className={cn("border-b border-border last:border-0", owner && "bg-[color-mix(in_oklch,var(--ok),transparent_90%)]")}>
                    <td className="px-4 py-2">
                      <div className="font-medium">{p.name_lcd}</div>
                      <div className="text-xs text-muted-foreground">
                        {ROLE[p.role]}
                        {p.role === "student" && p.course_codes.length > 0 && ` · ${p.course_codes.join(", ")}`}
                        {owner && " · card owner"}
                        {holder && " · tapped the card"}
                      </div>
                      <div className="font-mono text-[11px] text-muted-foreground nums sm:hidden">
                        {p.card_uid ?? "no card"} · slot {p.fp_slot ?? "—"}
                      </div>
                    </td>
                    <td className="hidden px-2 py-2 font-mono text-xs nums sm:table-cell">{p.card_uid ?? "—"}</td>
                    <td className="hidden px-2 py-2 font-mono text-xs nums sm:table-cell">{p.fp_slot ?? "—"}</td>
                    <td className="py-2 pr-4 pl-2">
                      <div className="flex flex-col items-end justify-end gap-1.5 sm:flex-row">
                        <Button size="sm" variant="outline" disabled={busy || verifying || !p.card_uid} onClick={() => p.card_uid && void tap(p.person_id, p.card_uid)}>
                          Tap card
                        </Button>
                        <Button size="sm" variant={owner ? "default" : "outline"} disabled={busy || p.fp_slot === null} onClick={() => void sim.finger(p.fp_slot)}>
                          Finger
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <form
        className="flex items-center gap-2 border-t border-border px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void sim.tapCard(uid);
          setUid("");
        }}
      >
        <Input value={uid} onChange={(e) => setUid(e.target.value)} placeholder="Any card UID, e.g. DEADBEEF" className="h-8 font-mono text-xs uppercase placeholder:normal-case" aria-label="Card UID" />
        <Button size="sm" type="submit" variant="outline" disabled={busy || uid.replace(/[^0-9a-f]/gi, "").length < 8}>
          Tap this card
        </Button>
      </form>
    </Panel>
  );
}

// ------------------------------------------------------------------------------------------- clock

const PRESETS = ["07:45", "07:55", "08:03", "08:20", "08:40", "12:05", "13:05", "13:20"];

export function ClockPanel({ sim, state, devTools }: { sim: DeviceSim; state: SimState; devTools: boolean }) {
  const now = sim.now();
  const [date, setDate] = useState(() => kigaliDate(now));
  const [time, setTime] = useState(() => formatInTimeZone(now, TZ, "HH:mm"));
  const weekday = kigaliWeekday(kigaliToUtc(date, "12:00"));
  const slots = (state.config?.timetable ?? []).filter((t) => t.weekday === weekday);

  const apply = (d: string, t: string) => {
    setDate(d);
    setTime(t);
    sim.setClock(kigaliToUtc(d, t));
  };

  return (
    <Panel
      title="Device clock"
      action={<span className={cn("font-mono text-xs nums", state.clock.mode === "sim" ? "text-late" : "text-muted-foreground")}>{state.clock.mode === "sim" ? "test clock" : "real time"}</span>}
    >
      <div className="px-4 py-3">
        <p className="font-mono text-lg nums">{formatInTimeZone(now, TZ, "EEE d MMM yyyy, HH:mm:ss")}</p>
        {!devTools ? (
          <p className="mt-1 text-xs text-muted-foreground">The test clock needs DEV_TEST_CLOCK=true on a development server.</p>
        ) : (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-8 w-40 text-xs" aria-label="Date" />
              <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="h-8 w-28 text-xs" aria-label="Time" />
              <Button size="sm" onClick={() => apply(date, time)}>Set</Button>
              {state.clock.mode === "sim" && (
                <Button size="sm" variant="ghost" onClick={() => sim.setClock(null)}>Back to real time</Button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {PRESETS.map((t) => (
                <button key={t} type="button" onClick={() => apply(date, t)} className="rounded border border-border px-2 py-0.5 font-mono text-xs nums hover:bg-muted">
                  {t}
                </button>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {WEEKDAY[weekday]} in this room: {slots.length === 0 ? "no classes" : slots.map((s) => `${s.course_code} ${s.course_name} ${s.start_local}–${s.end_local}`).join(" · ")}
            </p>
          </>
        )}
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------------------------------- network, queue, toggles

function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5 accent-[var(--primary)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

export function NetworkPanel({ sim, state, devTools, sound, setSound }: { sim: DeviceSim; state: SimState; devTools: boolean; sound: boolean; setSound: (v: boolean) => void }) {
  const sync = state.lastSync;
  return (
    <Panel
      title="Network and offline queue"
      action={
        <Button size="sm" variant={state.online ? "outline" : "default"} onClick={() => sim.setOnline(!state.online)}>
          {state.online ? "Go offline" : state.queue.length ? `Go online and send ${state.queue.length}` : "Go online"}
        </Button>
      }
    >
      <div className="grid gap-4 px-4 py-3 sm:grid-cols-2">
        <div className="space-y-1 text-sm">
          <p>
            Status: <strong className={state.online ? "text-ok" : "text-late"}>{state.online ? "online" : "offline"}</strong>
          </p>
          <p>Queued events: <span className="font-mono nums">{state.queue.length}</span></p>
          <p className="text-xs text-muted-foreground">
            Roster version {state.config?.roster_version ?? "—"}
            {state.config?.experiment && ` · experiment "${state.config.experiment.name}" at ${state.config.experiment.verify_rate_pct}%`}
          </p>
          {state.note && <p className="text-xs text-late">{state.note}</p>}
        </div>
        <div className="space-y-2">
          {devTools && <Toggle label="Force verification" hint="Every accepted card tap asks for a finger" checked={state.forceVerify} onChange={(v) => sim.setForceVerify(v)} />}
          <Toggle label="Poll commands every 5 s" checked={state.autoPoll} onChange={(v) => sim.setAutoPoll(v)} />
          <Toggle label="Buzzer sound" checked={sound} onChange={setSound} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2 border-t border-border px-4 py-3">
        <Button size="sm" variant="outline" disabled={!state.online} onClick={() => void sim.fetchConfig().catch(() => undefined)}>Reload config</Button>
        <Button size="sm" variant="outline" disabled={!state.online} onClick={() => void sim.heartbeat().catch(() => undefined)}>Heartbeat</Button>
        <Button size="sm" variant="outline" disabled={!state.online} onClick={() => void sim.pollCommands().catch(() => undefined)}>Poll commands</Button>
        <Button size="sm" variant="outline" onClick={() => void sim.reboot()}>Reboot</Button>
        {state.queue.length > 0 && (
          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => confirm("Delete the queued events without sending them?") && sim.clearQueue()}>
            Discard queue
          </Button>
        )}
      </div>

      {state.queue.length > 0 && (
        <div className="border-t border-border">
          <p className="px-4 pt-3 text-xs text-muted-foreground">queue.jsonl (oldest first)</p>
          <ol className="max-h-48 overflow-y-auto px-4 py-2 font-mono text-xs">
            {[...state.queue].sort((a, b) => a.device_time.localeCompare(b.device_time)).map((e) => (
              <li key={e.event_id} className="flex gap-3 py-0.5 nums">
                <span>{formatInTimeZone(new Date(e.device_time), TZ, "HH:mm:ss")}</span>
                <span className="w-24 shrink-0">{e.kind === "instructor_action" ? e.action : `${e.credential.type} ${e.credential.value}`}</span>
                <span>{e.device_result}</span>
                {e.verify && <span className="text-muted-foreground">verify {e.verify.reasons.join("+")}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}

      {sync && (
        <div className="border-t border-border">
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            Last sync: {sync.processed} processed by the server, {sync.results.length - sync.processed} duplicate or invalid
          </p>
          <ol className="max-h-48 overflow-y-auto px-4 py-2 font-mono text-xs">
            {sync.results.map((r) => (
              <li key={r.event_id} className="flex gap-3 py-0.5">
                <span className="w-20 shrink-0">{r.status}</span>
                <span className="w-36 shrink-0">{r.result ?? r.error}</span>
                {r.discrepancies && r.discrepancies.length > 0 && <span className="text-late">{r.discrepancies.join(", ")}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------------------------------- commands

const COMMAND_STATE = { new: "waiting", working: "on the device", done: "done", failed: "failed" } as const;

export function CommandsPanel({ sim, state }: { sim: DeviceSim; state: SimState }) {
  const list = [...state.commands].reverse();
  return (
    <Panel title="Commands from the website">
      {list.length === 0 ? (
        <Empty>None yet. Enrolment and card assignment from the admin pages arrive here.</Empty>
      ) : (
        <ul>
          {list.map((c) => {
            const open = c.state === "new" || c.state === "working";
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5 text-sm last:border-0">
                <span className="font-mono text-xs">{c.type}</span>
                <span className="text-muted-foreground">
                  {c.payload?.display_name}
                  {c.payload?.slot !== undefined && ` · slot ${c.payload.slot}`}
                </span>
                <span className={cn("text-xs", c.state === "failed" ? "text-proxy" : c.state === "done" ? "text-ok" : "text-late")}>{COMMAND_STATE[c.state]}</span>
                {open && (
                  <div className="ml-auto flex gap-1.5">
                    {c.type === "ENROLL" && c.state === "working" && (
                      <>
                        <Button size="sm" onClick={() => void sim.completeCommand(c.id, true)}>Enrolled</Button>
                        <Button size="sm" variant="outline" onClick={() => void sim.completeCommand(c.id, false, "Fingers did not match")}>Fingers did not match</Button>
                      </>
                    )}
                    {c.type === "READ_CARD" && c.state === "working" && (
                      <>
                        <span className="self-center text-xs text-muted-foreground">Tap a card on the device</span>
                        <Button size="sm" variant="outline" onClick={() => void sim.completeCommand(c.id, false, "No card tapped")}>Fail</Button>
                      </>
                    )}
                    {(c.type === "DELETE_FINGERPRINT" || c.type === "EMPTY_DATABASE") && (
                      <>
                        <Button size="sm" onClick={() => void sim.completeCommand(c.id, true)}>Done</Button>
                        <Button size="sm" variant="outline" onClick={() => void sim.completeCommand(c.id, false, "Sensor error")}>Fail</Button>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------------------------------- request log

function statusTone(e: LogEntry) {
  if (e.status === 0 || e.status >= 500) return "text-proxy";
  if (e.status >= 400) return "text-late";
  return "text-ok";
}

export function LogPanel({ sim, state }: { sim: DeviceSim; state: SimState }) {
  const timed = state.log.filter((e) => e.status > 0 && e.ms > 0);
  const median = timed.length ? [...timed].sort((a, b) => a.ms - b.ms)[Math.floor(timed.length / 2)].ms : null;
  return (
    <Panel
      title="Requests to /api/device"
      action={
        <div className="flex items-center gap-3">
          {median !== null && <span className="font-mono text-xs text-muted-foreground nums">median {median} ms</span>}
          {state.log.length > 0 && <Button size="sm" variant="ghost" onClick={() => sim.clearLog()}>Clear</Button>}
        </div>
      }
    >
      {state.log.length === 0 ? (
        <Empty>Every request the device makes is listed here, with the server&apos;s reply.</Empty>
      ) : (
        <ul className="max-h-[28rem] overflow-y-auto font-mono text-xs">
          {state.log.map((e) => (
            <li key={e.id} className="border-b border-border last:border-0">
              <details>
                <summary className="flex cursor-pointer items-center gap-3 px-4 py-1.5 hover:bg-muted/60">
                  <span className="text-muted-foreground nums">{new Date(e.at).toLocaleTimeString("en-GB")}</span>
                  <span className="w-10">{e.method}</span>
                  <span className="min-w-0 flex-1 truncate">{e.path}</span>
                  <span className="max-w-40 truncate text-muted-foreground">{(e.response as { result?: string; code?: string } | null)?.result ?? (e.response as { code?: string } | null)?.code ?? ""}</span>
                  <span className={cn("w-8 text-right nums", statusTone(e))}>{e.status || "—"}</span>
                  <span className="w-14 text-right text-muted-foreground nums">{e.ms ? `${e.ms} ms` : ""}</span>
                </summary>
                <div className="grid gap-2 bg-muted/40 px-4 py-2 lg:grid-cols-2">
                  {e.request !== undefined && (
                    <pre className="overflow-x-auto whitespace-pre-wrap break-all">{JSON.stringify(e.request, null, 2)}</pre>
                  )}
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all">{JSON.stringify(e.response, null, 2)}</pre>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
