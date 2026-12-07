"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/field";
import { ConfirmButton } from "@/components/confirm-button";
import { Panel } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { runAction } from "@/lib/client/run-action";
import { fmtDate, fmtDateTime } from "@/lib/time";
import { assignCardUid, cancelCommand, removeCard, requestCardRead, requestDeleteFingerprint, requestEnroll } from "../actions";

export type Command = {
  id: string;
  type: string;
  status: "pending" | "sent" | "in_progress" | "done" | "failed" | "expired" | "cancelled";
  device_id: string;
  created_at: string;
  completed_at: string | null;
  error: string | null;
  payload: { slot?: number } | null;
};
export type DeviceOpt = { id: string; name: string; online: boolean };
export type Print = { device_id: string; slot: number; enrolled_at: string };

const STATUS: Record<Command["status"], { label: string; tone: "muted" | "ok" | "late" | "proxy" }> = {
  pending: { label: "Waiting for the device", tone: "late" },
  sent: { label: "Device received it", tone: "late" },
  in_progress: { label: "On the device now", tone: "late" },
  done: { label: "Done", tone: "ok" },
  failed: { label: "Failed", tone: "proxy" },
  expired: { label: "Expired", tone: "muted" },
  cancelled: { label: "Cancelled", tone: "muted" },
};
const WHAT: Record<string, string> = { READ_CARD: "Read card", ENROLL: "Enroll fingerprint", DELETE_FINGERPRINT: "Delete fingerprint" };
const OPEN = new Set(["pending", "sent", "in_progress"]);

/**
 * Card + fingerprints of one person, and the device commands that change them.
 * Command status updates arrive live (Supabase Realtime on device_commands).
 */
export function Credentials({ profileId, firstName, card, prints, devices, initialCommands }: {
  profileId: string;
  firstName: string;
  card: { uid: string; assigned_at: string } | null;
  prints: Print[];
  devices: DeviceOpt[];
  initialCommands: Command[];
}) {
  const router = useRouter();
  const [commands, setCommands] = useState(initialCommands);
  const [deviceId, setDeviceId] = useState(devices[0]?.id ?? "");
  const [typing, setTyping] = useState(false);
  const [uid, setUid] = useState("");
  const [pending, start] = useTransition();
  const name = (id: string) => devices.find((d) => d.id === id)?.name ?? "Removed device";

  // Server data wins after a refresh (e.g. a new command was queued by an action)
  const [seen, setSeen] = useState(initialCommands);
  if (seen !== initialCommands) {
    setSeen(initialCommands);
    setCommands(initialCommands);
  }

  useEffect(() => {
    const db = getBrowserSupabase();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const channel = db
      .channel(`commands:${profileId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "device_commands", filter: `target_profile_id=eq.${profileId}` }, (msg) => {
        const row = msg.new as Command;
        if (!row?.id) return;
        setCommands((list) => (list.some((c) => c.id === row.id) ? list.map((c) => (c.id === row.id ? { ...c, ...row } : c)) : [row, ...list]));
        if (row.status === "done" || row.status === "failed") router.refresh(); // card / fingerprint changed
      })
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") retry = setTimeout(() => channel.subscribe(), 3000);
      });
    return () => {
      clearTimeout(retry);
      void db.removeChannel(channel);
    };
  }, [profileId, router]);

  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, after?: () => void) =>
    start(async () => {
      if (await runAction(fn)) {
        after?.();
        router.refresh();
      }
    });

  const openCommands = commands.filter((c) => OPEN.has(c.status));
  const busy = (type: string, device?: string) => openCommands.some((c) => c.type === type && (!device || c.device_id === device));

  return (
    <div className="grid gap-6">
      <Panel title="Card">
        <div className="space-y-4 px-4 py-4">
          {card ? (
            <p className="text-sm">
              <span className="font-mono text-base nums">{card.uid}</span>
              <span className="ml-2 text-muted-foreground">since {fmtDate(card.assigned_at)}</span>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">No card yet. {firstName} can still use a fingerprint.</p>
          )}

          {devices.length > 1 && (
            <label className="flex items-center gap-2 text-sm">
              Device
              <Select value={deviceId} onChange={(e) => setDeviceId(e.target.value)} className="h-8 w-56">
                {devices.map((d) => <option key={d.id} value={d.id}>{d.name}{d.online ? "" : " (offline)"}</option>)}
              </Select>
            </label>
          )}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending || !deviceId || busy("READ_CARD", deviceId)} onClick={() => run(() => requestCardRead(profileId, deviceId))}>
              {card ? "Replace: tap new card" : "Tap card on device"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setTyping((t) => !t)}>Type the UID</Button>
            {card && (
              <ConfirmButton
                title={`Remove card ${card.uid}?`}
                description={<p>The card stops working on every device. {firstName} can still check in with a fingerprint.</p>}
                confirmLabel="Remove card"
                destructive
                onConfirm={() => runAction(() => removeCard(profileId)).then((ok) => (ok && router.refresh(), ok))}
              >
                Remove
              </ConfirmButton>
            )}
          </div>
          {typing && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => assignCardUid(profileId, uid), () => { setTyping(false); setUid(""); });
              }}
            >
              <Input value={uid} onChange={(e) => setUid(e.target.value)} placeholder="A1B2C3D4" className="h-8 w-48 font-mono uppercase placeholder:normal-case" aria-label="Card UID" autoFocus />
              <Button size="sm" type="submit" disabled={pending}>{pending && <Loader2 className="animate-spin" />}Save</Button>
            </form>
          )}
        </div>
      </Panel>

      <Panel title="Fingerprints">
        {devices.length === 0 ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">No devices yet. Add one under <Link href="/admin/devices" className="underline">Devices</Link>.</p>
        ) : (
          <ul>
            {devices.map((d) => {
              const p = prints.find((x) => x.device_id === d.id);
              const enrolling = busy("ENROLL", d.id);
              return (
                <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/70 px-4 py-3 first:border-t-0">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{d.name} {!d.online && <span className="font-normal text-muted-foreground">· offline</span>}</p>
                    <p className="text-xs text-muted-foreground">{p ? `Slot ${p.slot}, enrolled ${fmtDate(p.enrolled_at)}` : "Not enrolled on this device"}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant={p ? "outline" : "default"} disabled={pending || enrolling} onClick={() => run(() => requestEnroll(profileId, d.id))}>
                      {enrolling ? "Enrolment waiting…" : p ? "Re-enroll" : "Enroll"}
                    </Button>
                    {p && (
                      <ConfirmButton
                        title={`Delete the fingerprint on ${d.name}?`}
                        description={<p>The device removes slot {p.slot}. {firstName} will need a card to check in there until enrolled again.</p>}
                        confirmLabel="Delete fingerprint"
                        destructive
                        disabled={busy("DELETE_FINGERPRINT", d.id)}
                        onConfirm={() => runAction(() => requestDeleteFingerprint(profileId, d.id)).then((ok) => (ok && router.refresh(), ok))}
                      >
                        Delete
                      </ConfirmButton>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Device requests" action={<Link href="/dev/simulator" className="text-xs text-muted-foreground underline-offset-4 hover:underline">No hardware? Use the simulator</Link>}>
        {commands.length === 0 ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">Card reads and fingerprint enrolments sent to a device appear here, with their progress.</p>
        ) : (
          <ul>
            {commands.slice(0, 8).map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/70 px-4 py-2.5 text-sm first:border-t-0">
                <span className="font-medium">{WHAT[c.type] ?? c.type}</span>
                <span className="text-muted-foreground">
                  {name(c.device_id)}{c.payload?.slot ? `, slot ${c.payload.slot}` : ""} · {fmtDateTime(c.created_at)}
                </span>
                <span className="ml-auto flex items-center gap-2">
                  {OPEN.has(c.status) && <Loader2 className="size-3.5 animate-spin text-late" aria-hidden />}
                  <Tag tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Tag>
                  {OPEN.has(c.status) && (
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => cancelCommand(c.id))}>Cancel</Button>
                  )}
                </span>
                {c.error && c.status !== "done" && <p className="w-full text-xs text-proxy">{c.error}</p>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
