"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select } from "@/components/field";
import { ConfirmButton } from "@/components/confirm-button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { runAction } from "@/lib/client/run-action";
import { createDevice, deleteRoom, saveRoom, updateDevice } from "../actions";
import { KeyReveal } from "./key-reveal";

type Room = { id: string; name: string; building: string | null };

// ---------------------------------------------------------------- rooms

export function RoomRow({ room, deviceNames, slotCount }: { room: Room; deviceNames: string[]; slotCount: number }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState({ name: room.name, building: room.building ?? "" });
  const [pending, start] = useTransition();
  const router = useRouter();

  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center gap-2 px-4 py-2"
        onSubmit={(e) => { e.preventDefault(); start(async () => { if (await runAction(() => saveRoom(room.id, v))) { setEditing(false); router.refresh(); } }); }}
      >
        <Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} className="h-8 w-40" aria-label="Room name" />
        <Input value={v.building} onChange={(e) => setV({ ...v, building: e.target.value })} placeholder="Building" className="h-8 w-40" aria-label="Building" />
        <Button size="sm" type="submit" disabled={pending}>Save</Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => setEditing(false)}>Cancel</Button>
      </form>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
      <span className="font-medium">{room.name}</span>
      {room.building && <span className="text-muted-foreground">{room.building}</span>}
      <span className="text-xs text-muted-foreground">
        {deviceNames.length ? deviceNames.join(", ") : "no device"} · {slotCount} weekly slot{slotCount === 1 ? "" : "s"}
      </span>
      <span className="ml-auto flex gap-1">
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Rename</Button>
        <ConfirmButton
          variant="ghost"
          title={`Remove ${room.name}?`}
          description={<p>Only possible when no device and no timetable slot uses it.</p>}
          confirmLabel="Remove room"
          destructive
          onConfirm={() => runAction(() => deleteRoom(room.id)).then((ok) => (ok && router.refresh(), ok))}
        >
          Remove
        </ConfirmButton>
      </span>
    </div>
  );
}

export function AddRoom() {
  const [v, setV] = useState({ name: "", building: "" });
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <form
      className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3"
      onSubmit={(e) => { e.preventDefault(); start(async () => { if (await runAction(() => saveRoom(null, v))) { setV({ name: "", building: "" }); router.refresh(); } }); }}
    >
      <Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Room, e.g. Room C" className="h-8 w-40" aria-label="New room name" />
      <Input value={v.building} onChange={(e) => setV({ ...v, building: e.target.value })} placeholder="Building (optional)" className="h-8 w-44" aria-label="New room building" />
      <Button size="sm" type="submit" variant="outline" disabled={pending || !v.name.trim()}>{pending && <Loader2 className="animate-spin" />}Add room</Button>
    </form>
  );
}

// ---------------------------------------------------------------- devices

type DeviceValues = { name: string; room_id: string; fp_capacity: string; active: boolean };

function DeviceFields({ v, setV, rooms }: { v: DeviceValues; setV: (v: DeviceValues) => void; rooms: Room[] }) {
  return (
    <>
      <Field label="Name" htmlFor="dname"><Input id="dname" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Room C Device" className="h-9" required /></Field>
      <Field label="Room" htmlFor="droom" hint="The device opens the classes timetabled in this room.">
        <Select id="droom" value={v.room_id} onChange={(e) => setV({ ...v, room_id: e.target.value })} className="h-9">
          <option value="">Not installed yet</option>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </Select>
      </Field>
      <Field label="Fingerprint capacity" htmlFor="dcap" hint="Templates the sensor can hold. The AS608 holds 162.">
        <Input id="dcap" inputMode="numeric" value={v.fp_capacity} onChange={(e) => setV({ ...v, fp_capacity: e.target.value.replace(/\D/g, "").slice(0, 4) })} className="h-9 w-28 font-mono" />
      </Field>
    </>
  );
}

export function AddDevice({ rooms }: { rooms: Room[] }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<DeviceValues>({ name: "", room_id: "", fp_capacity: "162", active: true });
  const [key, setKey] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setKey(null); setV({ name: "", room_id: "", fp_capacity: "162", active: true }); router.refresh(); } }}>
      <DialogTrigger asChild><Button>Add device</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{key ? `${v.name}: device key` : "Add a device"}</DialogTitle>
          <DialogDescription>{key ? "Enter this key in the device during Wi-Fi setup." : "One device per classroom. You get its key in the next step."}</DialogDescription>
        </DialogHeader>
        {key ? (
          <>
            <KeyReveal deviceKey={key} />
            <Button onClick={() => setOpen(false)}>I have saved the key</Button>
          </>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                try {
                  const r = await createDevice(v);
                  if (!r.ok) return void toast.error(r.error);
                  setKey(r.data!.key);
                } catch {
                  toast.error("Could not reach the server. Try again.");
                }
              });
            }}
          >
            <DeviceFields v={v} setV={setV} rooms={rooms} />
            <Button type="submit" disabled={pending}>{pending && <Loader2 className="animate-spin" />}Create device and key</Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function EditDevice({ id, initial, rooms }: { id: string; initial: DeviceValues; rooms: Room[] }) {
  const [v, setV] = useState(initial);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); start(async () => { if (await runAction(() => updateDevice(id, v))) router.refresh(); }); }}>
      <DeviceFields v={v} setV={setV} rooms={rooms} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} className="mt-0.5 accent-[var(--primary)]" />
        <span>Active<span className="block text-xs text-muted-foreground">A disabled device is refused by the server (lost or stolen device).</span></span>
      </label>
      <div><Button type="submit" disabled={pending} className="h-9">{pending && <Loader2 className="animate-spin" />}Save</Button></div>
    </form>
  );
}
