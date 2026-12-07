import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Empty } from "@/components/stat";
import { devToolsEnabled } from "@/lib/device/auth";
import { simKeys } from "@/lib/device/sim-keys";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { cn } from "@/lib/utils";
import { KeyForm } from "./_sim/key-form";
import { Simulator } from "./_sim/simulator";

export const metadata: Metadata = { title: "Device simulator" };

export default async function SimulatorPage({ searchParams }: PageProps<"/dev/simulator">) {
  const { device: wanted } = await searchParams;
  const db = getAdminSupabase();
  const [{ data: devices, error }, keys] = await Promise.all([
    db.from("devices").select("id, name, active, rooms(name)").order("name"),
    simKeys(),
  ]);
  if (error) throw new Error(`devices: ${error.message}`);

  const list = (devices ?? []) as unknown as { id: string; name: string; active: boolean; rooms: { name: string } | null }[];
  const current = list.find((d) => d.id === wanted) ?? list.find((d) => keys[d.id]) ?? list[0];
  const devTools = devToolsEnabled();

  return (
    <>
      <PageHeader
        title="Device simulator"
        description={
          <>
            A software copy of the classroom device. It calls the real <span className="font-mono text-xs">/api/device</span> endpoints
            with the device&apos;s key, so everything it does is recorded like a real scan.
            {!devTools && " The test clock and forced verification are off on this server."}
          </>
        }
      />
      {list.length === 0 ? (
        <Empty>No devices yet. Create one under Rooms & Devices (or run npm run seed).</Empty>
      ) : (
        <>
          {list.length > 1 && (
            <nav className="mb-6 flex flex-wrap gap-2 text-sm" aria-label="Devices">
              {list.map((d) => (
                <Link
                  key={d.id}
                  href={`/dev/simulator?device=${d.id}`}
                  className={cn("rounded border px-3 py-1", d.id === current!.id ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted")}
                >
                  {d.name}
                  {!keys[d.id] && <span className="ml-1 text-xs opacity-70">(no key)</span>}
                </Link>
              ))}
            </nav>
          )}
          {!current!.active ? (
            <Empty>{current!.name} is disabled. Enable it on the devices page first.</Empty>
          ) : keys[current!.id] ? (
            <Simulator key={current!.id} deviceId={current!.id} devTools={devTools} />
          ) : (
            <KeyForm deviceId={current!.id} deviceName={current!.name} />
          )}
        </>
      )}
    </>
  );
}
