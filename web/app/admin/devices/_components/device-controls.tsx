"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/confirm-button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tag } from "@/components/link-tabs";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { runAction } from "@/lib/client/run-action";
import { fmtDateTime } from "@/lib/time";
import { deleteDevice, regenerateDeviceKey, sendDeviceCommand } from "../actions";
import { KeyReveal } from "./key-reveal";

export function KeyControls({ id, name, neverSeen }: { id: string; name: string; neverSeen: boolean }) {
  const [key, setKey] = useState<string | null>(null);
  const router = useRouter();
  return (
    <div className="flex flex-wrap gap-2">
      <ConfirmButton
        variant="outline"
        title={`New key for ${name}?`}
        description={<p>The current key stops working at once. The device stays offline until the new key is entered in its Wi-Fi setup.</p>}
        confirmLabel="Create new key"
        destructive
        onConfirm={async () => {
          try {
            const r = await regenerateDeviceKey(id);
            if (!r.ok) { toast.error(r.error); return false; }
            setKey(r.data!.key);
            return true;
          } catch { toast.error("Could not reach the server. Try again."); return false; }
        }}
      >
        New key
      </ConfirmButton>
      {neverSeen && (
        <ConfirmButton
          variant="ghost"
          title={`Delete ${name}?`}
          description={<p>Only possible for a device that has never connected. Devices with history can be disabled instead.</p>}
          confirmLabel="Delete device"
          destructive
          onConfirm={() => runAction(() => deleteDevice(id)).then((ok) => { if (ok) router.push("/admin/devices"); return ok; })}
        >
          Delete
        </ConfirmButton>
      )}
      <Dialog open={!!key} onOpenChange={(o) => { if (!o) setKey(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{name}: new device key</DialogTitle>
            <DialogDescription>The old key no longer works.</DialogDescription>
          </DialogHeader>
          {key && <KeyReveal deviceKey={key} />}
          <Button onClick={() => setKey(null)}>I have saved the key</Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function CommandButtons({ id, name, disabled }: { id: string; name: string; disabled: boolean }) {
  const send = (t: "SYNC_TIME" | "SYNC_ROSTER" | "REBOOT", confirm?: string) => runAction(() => sendDeviceCommand(id, t, confirm));
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => void send("SYNC_TIME")}>Sync time</Button>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => void send("SYNC_ROSTER")}>Download roster</Button>
      <ConfirmButton size="sm" variant="outline" disabled={disabled} title={`Restart ${name}?`} description={<p>The device restarts after finishing the current scan. Scans are refused for about 20 seconds.</p>} confirmLabel="Restart" onConfirm={() => send("REBOOT")}>
        Restart
      </ConfirmButton>
      <ConfirmButton
        size="sm"
        variant="outline"
        disabled={disabled}
        destructive
        typeToConfirm="EMPTY"
        title={`Erase every fingerprint on ${name}?`}
        description={<p>All templates stored in the sensor are deleted and every person must enroll again on this device. Their slot records here are removed when the device confirms.</p>}
        confirmLabel="Erase sensor"
        onConfirm={() => runAction(() => sendDeviceCommand(id, "EMPTY_DATABASE", "EMPTY"))}
      >
        Erase sensor
      </ConfirmButton>
    </div>
  );
}

type Cmd = { id: string; type: string; status: string; created_at: string; completed_at: string | null; error: string | null; payload: Record<string, unknown>; who: string | null };

const TONE: Record<string, "ok" | "late" | "proxy" | undefined> = { done: "ok", failed: "proxy", pending: "late", sent: "late", in_progress: "late", cancelled: undefined, expired: undefined };
const LABEL: Record<string, string> = { ENROLL: "Enroll fingerprint", READ_CARD: "Read card", DELETE_FINGERPRINT: "Delete fingerprint", EMPTY_DATABASE: "Erase sensor", SYNC_TIME: "Sync time", SYNC_ROSTER: "Download roster", REBOOT: "Restart" };

/** Command history; refreshes the page whenever a command for this device changes. */
export function CommandHistory({ deviceId, commands }: { deviceId: string; commands: Cmd[] }) {
  const router = useRouter();
  useEffect(() => {
    const db = getBrowserSupabase();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const channel = db
      .channel(`device-commands:${deviceId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "device_commands", filter: `device_id=eq.${deviceId}` }, () => router.refresh())
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") retry = setTimeout(() => channel.subscribe(), 3000);
      });
    return () => { clearTimeout(retry); void db.removeChannel(channel); };
  }, [deviceId, router]);

  if (commands.length === 0) return <p className="px-4 py-4 text-sm text-muted-foreground">No commands sent yet.</p>;
  return (
    <ul className="divide-y divide-border/70">
      {commands.map((c) => (
        <li key={c.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2 text-sm">
          <span className="font-medium">{LABEL[c.type] ?? c.type}</span>
          {c.who && <span className="text-muted-foreground">{c.who}</span>}
          {typeof c.payload?.slot === "number" && <span className="font-mono text-xs text-muted-foreground">slot {c.payload.slot}</span>}
          <Tag tone={TONE[c.status]}>{c.status.replace("_", " ")}</Tag>
          <span className="ml-auto text-xs text-muted-foreground">{fmtDateTime(c.completed_at ?? c.created_at)}</span>
          {c.error && <span className="w-full text-xs text-proxy">{c.error}</span>}
        </li>
      ))}
    </ul>
  );
}
