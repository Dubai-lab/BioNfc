import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { fmtDateTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { AddDevice, AddRoom, RoomRow } from "./_components/device-forms";

export const metadata: Metadata = { title: "Devices" };

const ONLINE_MS = 2 * 60_000;

export default async function DevicesPage() {
  await requireRole("admin");
  const db = await getServerSupabase();
  const [rooms, devices, slots] = await Promise.all([
    db.from("rooms").select("id, name, building").order("name"),
    db.from("devices").select("id, name, room_id, active, last_seen_at, firmware, stored_templates, fp_capacity, queue_length, wifi_rssi, rooms(name), fingerprints(count)").order("name"),
    db.from("timetable_slots").select("room_id"),
  ]);
  for (const r of [rooms, devices, slots]) if (r.error) throw new Error(r.error.message);
  const now = new Date().getTime();
  const list = devices.data ?? [];

  return (
    <>
      <PageHeader title="Rooms and devices" description="One reader per classroom. A device counts as offline after 2 minutes without contact." actions={<AddDevice rooms={rooms.data ?? []} />} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel title="Devices">
          {list.length === 0 ? (
            <Empty>No devices yet. Add one, then enter its key in the device during Wi-Fi setup.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-normal">Device</th>
                    <th className="px-4 py-2 font-normal">Status</th>
                    <th className="px-4 py-2 font-normal">Fingerprints</th>
                    <th className="hidden px-4 py-2 font-normal lg:table-cell">Queue</th>
                    <th className="hidden px-4 py-2 font-normal lg:table-cell">Firmware</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((d) => {
                    const online = d.active && !!d.last_seen_at && now - new Date(d.last_seen_at).getTime() < ONLINE_MS;
                    const enrolled = (d.fingerprints as unknown as { count: number }[])[0]?.count ?? 0;
                    return (
                      <tr key={d.id} className={cn("border-t border-border/70", !d.active && "text-muted-foreground")}>
                        <td className="px-4 py-2.5">
                          <Link href={`/admin/devices/${d.id}`} className="font-medium underline-offset-4 hover:underline">{d.name}</Link>
                          <div className="text-xs text-muted-foreground">{(d.rooms as unknown as { name: string } | null)?.name ?? "No room"}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          {!d.active ? <Tag>Disabled</Tag> : online ? <Tag tone="ok">Online</Tag> : <Tag tone="late">Offline</Tag>}
                          <div className="mt-0.5 text-xs text-muted-foreground">{d.last_seen_at ? `seen ${fmtDateTime(d.last_seen_at)}` : "never connected"}</div>
                        </td>
                        <td className="px-4 py-2.5 nums">{enrolled} / {d.fp_capacity}</td>
                        <td className="hidden px-4 py-2.5 nums lg:table-cell">{d.queue_length ?? "—"}</td>
                        <td className="hidden px-4 py-2.5 font-mono text-xs lg:table-cell">{d.firmware ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel title="Rooms" className="self-start">
          {(rooms.data ?? []).length === 0 && <p className="px-4 py-4 text-sm text-muted-foreground">No rooms yet.</p>}
          <div className="divide-y divide-border/70">
            {(rooms.data ?? []).map((r) => (
              <RoomRow key={r.id} room={r} deviceNames={list.filter((d) => d.room_id === r.id).map((d) => d.name)} slotCount={(slots.data ?? []).filter((s) => s.room_id === r.id).length} />
            ))}
          </div>
          <AddRoom />
        </Panel>
      </div>
    </>
  );
}
