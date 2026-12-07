import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/app-shell";
import { Panel, Stat } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { fmtDateTime } from "@/lib/time";
import { EditDevice } from "../_components/device-forms";
import { CommandButtons, CommandHistory, KeyControls } from "../_components/device-controls";

export const metadata: Metadata = { title: "Device" };

type Named = { full_name: string } | null;

export default async function DevicePage({ params }: PageProps<"/admin/devices/[id]">) {
  await requireRole("admin");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = await getServerSupabase();
  const [device, rooms, fps, cmds, scans] = await Promise.all([
    db.from("devices").select("*, rooms(name)").eq("id", id).maybeSingle(),
    db.from("rooms").select("id, name, building").order("name"),
    db.from("fingerprints").select("slot, enrolled_at, profiles(id, full_name, role)").eq("device_id", id).order("slot"),
    db.from("device_commands").select("id, type, status, created_at, completed_at, error, payload, profiles:target_profile_id(full_name)").eq("device_id", id).order("created_at", { ascending: false }).limit(15),
    db.from("scan_events").select("id, kind, credential_type, result, reason, received_at, profiles(full_name)").eq("device_id", id).order("received_at", { ascending: false }).limit(12),
  ]);
  for (const r of [device, rooms, fps, cmds, scans]) if (r.error) throw new Error(r.error.message);
  const d = device.data;
  if (!d) notFound();

  const now = new Date().getTime();
  const online = d.active && !!d.last_seen_at && now - new Date(d.last_seen_at).getTime() < 120_000;
  const enrolled = fps.data ?? [];

  return (
    <>
      <PageHeader
        title={d.name}
        description={<><Link href="/admin/devices" className="underline-offset-4 hover:underline">Devices</Link> · {(d.rooms as unknown as Named & { name: string })?.name ?? "No room"}</>}
        actions={<KeyControls id={d.id} name={d.name} neverSeen={!d.last_seen_at} />}
      />
      <div className="mb-8 grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-4">
        <Stat label="Status" value={!d.active ? "Disabled" : online ? "Online" : "Offline"} tone={!d.active ? undefined : online ? "ok" : "late"} note={d.last_seen_at ? `seen ${fmtDateTime(d.last_seen_at)}` : "never connected"} />
        <Stat label="Fingerprints" value={`${enrolled.length} / ${d.fp_capacity}`} note={d.stored_templates != null ? `sensor reports ${d.stored_templates}` : undefined} />
        <Stat label="Offline queue" value={d.queue_length ?? "—"} note={d.sd_free_mb != null ? `${d.sd_free_mb} MB free on SD` : undefined} />
        <Stat label="Firmware" value={<span className="font-mono text-base">{d.firmware ?? "—"}</span>} note={d.wifi_rssi != null ? `Wi-Fi ${d.wifi_rssi} dBm` : undefined} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <Panel title="Settings">
            <div className="p-4"><EditDevice id={d.id} rooms={rooms.data ?? []} initial={{ name: d.name, room_id: d.room_id ?? "", fp_capacity: String(d.fp_capacity), active: d.active }} /></div>
          </Panel>
          <Panel title="Send to device">
            <div className="space-y-3 p-4">
              <CommandButtons id={d.id} name={d.name} disabled={!d.active} />
              <p className="text-xs text-muted-foreground">Enrolling fingerprints and reading cards start from a person&apos;s page.</p>
            </div>
          </Panel>
          <Panel title="Recent commands">
            <CommandHistory
              deviceId={d.id}
              commands={(cmds.data ?? []).map((c) => ({ ...c, payload: (c.payload ?? {}) as Record<string, unknown>, who: (c.profiles as unknown as Named)?.full_name ?? null }))}
            />
          </Panel>
        </div>

        <div className="space-y-6">
          <Panel title={`Fingerprints stored (${enrolled.length})`}>
            {enrolled.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">No one is enrolled on this device.</p>
            ) : (
              <div className="max-h-96 overflow-y-auto">
                <table className="w-full text-sm">
                  <tbody>
                    {enrolled.map((f) => {
                      const p = f.profiles as unknown as { id: string; full_name: string; role: string } | null;
                      return (
                        <tr key={f.slot} className="border-t border-border/70 first:border-t-0">
                          <td className="w-16 px-4 py-2 font-mono text-xs text-muted-foreground">#{f.slot}</td>
                          <td className="px-4 py-2">{p ? <Link href={`/admin/people/${p.id}`} className="underline-offset-4 hover:underline">{p.full_name}</Link> : "—"}</td>
                          <td className="px-4 py-2 text-right text-xs text-muted-foreground capitalize">{p?.role}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          <Panel title="Recent scans">
            {(scans.data ?? []).length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">No scans received yet.</p>
            ) : (
              <ul className="divide-y divide-border/70">
                {(scans.data ?? []).map((s) => (
                  <li key={s.id} className="flex flex-wrap items-baseline gap-x-3 px-4 py-2 text-sm">
                    <span className="w-28 shrink-0 text-xs text-muted-foreground nums">{fmtDateTime(s.received_at).slice(-12)}</span>
                    <span>{(s.profiles as unknown as Named)?.full_name ?? <span className="text-muted-foreground">Unknown {s.credential_type ?? ""}</span>}</span>
                    <Tag tone={s.result === "SUSPECTED_PROXY" ? "proxy" : s.result === "REJECTED" || s.result === "UNKNOWN_CREDENTIAL" ? "late" : "muted"}>{s.result.replace(/_/g, " ").toLowerCase()}</Tag>
                    {s.reason && <span className="text-xs text-muted-foreground">{s.reason.replace(/_/g, " ")}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
