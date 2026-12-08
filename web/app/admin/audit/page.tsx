import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/field";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { parseRange } from "@/lib/reports";
import { fmtDate, fmtDateTime } from "@/lib/time";

export const metadata: Metadata = { title: "Audit log" };

const AREA: Record<string, string> = {
  session: "Class", attendance: "Attendance", proxy: "Proxy review", person: "Account", card: "Card", fingerprint: "Fingerprint",
  device: "Device", command: "Device command", course: "Course", enrollment: "Enrollment", timetable: "Timetable", room: "Room",
  settings: "Settings", auth: "Sign-in", experiment: "Experiment",
};
const PAGE = 50;

type Row = { id: number; actor_id: string | null; action: string; entity: string; entity_id: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; at: string };

/** Only the fields that changed (or everything for a create/delete), shortened for one line. */
function changes(before: Record<string, unknown> | null, after: Record<string, unknown> | null, names: Map<string, string>): [string, string][] {
  const show = (v: unknown) => {
    if (v === null || v === undefined) return "—";
    if (typeof v === "string" && names.has(v)) return names.get(v)!;
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return /^\d{4}-\d{2}-\d{2}T/.test(s) ? fmtDateTime(s) : s.length > 60 ? `${s.slice(0, 57)}…` : s;
  };
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  return keys
    .filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k]))
    .slice(0, 6)
    .map((k) => [k.replace(/_/g, " "), before && k in before ? `${show(before[k])} → ${show(after?.[k])}` : show(after?.[k])]);
}

export default async function AuditPage({ searchParams }: PageProps<"/admin/audit">) {
  await requireRole("admin");
  const sp = await searchParams;
  const db = await getServerSupabase();
  const area = typeof sp.area === "string" && AREA[sp.area] ? sp.area : "";
  const actor = typeof sp.actor === "string" && /^[0-9a-f-]{36}$|^system$/.test(sp.actor) ? sp.actor : "";
  const range = parseRange({ from: sp.from, to: sp.to });
  const page = Math.max(1, Number(sp.page) || 1);

  let q = db.from("audit_log").select("id, actor_id, action, entity, entity_id, before, after, at", { count: "exact" })
    .gte("at", range.fromUtc).lt("at", range.toUtcExclusive)
    .order("at", { ascending: false }).order("id", { ascending: false })
    .range((page - 1) * PAGE, page * PAGE - 1);
  if (area) q = q.like("action", `${area}.%`);
  if (actor === "system") q = q.is("actor_id", null);
  else if (actor) q = q.eq("actor_id", actor);
  const [res, staff] = await Promise.all([q, db.from("profiles").select("id, full_name, role").in("role", ["admin", "instructor"]).order("full_name")]);
  if (res.error) throw new Error(res.error.message);
  const rows = (res.data ?? []) as Row[];
  const total = res.count ?? 0;

  // names for actors and for the records the entries are about
  const ids = (entity: string) => [...new Set(rows.filter((r) => r.entity === entity && r.entity_id).map((r) => r.entity_id!.split(":")[0]))];
  const uuidOnly = (xs: string[]) => xs.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  // ids that appear inside the before/after details (device_id, profile_id, room_id…)
  const detailIds = uuidOnly([...new Set(rows.flatMap((r) => [...Object.values(r.before ?? {}), ...Object.values(r.after ?? {})]).filter((v): v is string => typeof v === "string"))]).slice(0, 200);
  const [people, sessions, records, courses, devices, roomsRes] = await Promise.all([
    db.from("profiles").select("id, full_name").in("id", uuidOnly([...new Set([...rows.map((r) => r.actor_id).filter((x): x is string => !!x), ...ids("profile"), ...detailIds])])),
    db.from("class_sessions").select("id, session_date, courses(code, name)").in("id", uuidOnly(ids("class_session"))),
    db.from("attendance_records").select("id, students(profiles(full_name)), class_sessions(session_date, courses(code))").in("id", uuidOnly(ids("attendance_record"))),
    db.from("courses").select("id, code, name").in("id", uuidOnly(ids("course"))),
    db.from("devices").select("id, name").in("id", uuidOnly([...ids("device"), ...ids("fingerprint"), ...detailIds])),
    db.from("rooms").select("id, name").in("id", detailIds),
  ]);
  const name = new Map<string, string>();
  for (const p of people.data ?? []) name.set(p.id, p.full_name);
  for (const s of (sessions.data ?? []) as unknown as { id: string; session_date: string; courses: { code: string; name: string } | null }[]) name.set(s.id, `${s.courses?.code ?? ""} ${s.courses?.name ?? ""}, ${fmtDate(s.session_date)}`);
  for (const r of (records.data ?? []) as unknown as { id: string; students: { profiles: { full_name: string } | null } | null; class_sessions: { session_date: string; courses: { code: string } | null } | null }[]) {
    name.set(r.id, `${r.students?.profiles?.full_name ?? "student"} in ${r.class_sessions?.courses?.code ?? ""} on ${r.class_sessions ? fmtDate(r.class_sessions.session_date) : ""}`);
  }
  for (const c of courses.data ?? []) name.set(c.id, `${c.code} ${c.name}`);
  for (const d of devices.data ?? []) name.set(d.id, d.name);
  for (const r of roomsRes.data ?? []) name.set(r.id, r.name);
  const about = (r: Row) => {
    if (!r.entity_id) return r.entity.replace(/_/g, " ");
    if (r.entity === "card") return `card ${r.entity_id}`;
    if (r.entity === "fingerprint") { const [dev, slot] = r.entity_id.split(":"); return `slot ${slot} on ${name.get(dev) ?? "a deleted device"}`; }
    return name.get(r.entity_id) ?? `${r.entity.replace(/_/g, " ")} (deleted)`;
  };
  const sessionHref = (r: Row) => (r.entity === "class_session" && r.entity_id && name.has(r.entity_id) ? `/admin/sessions/${r.entity_id}` : null);

  const pageHref = (p: number) => `/admin/audit?${new URLSearchParams({ ...(area ? { area } : {}), ...(actor ? { actor } : {}), from: range.from, to: range.to, page: String(p) })}`;

  return (
    <>
      <PageHeader title="Audit log" description="Every change made on the website or by a reader, with who made it. Entries cannot be edited or deleted from here." />
      <form method="get" className="mb-6 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs text-muted-foreground">Area
          <Select name="area" defaultValue={area} className="h-9 w-44">
            <option value="">Everything</option>
            {Object.entries(AREA).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">Who
          <Select name="actor" defaultValue={actor} className="h-9 w-48">
            <option value="">Anyone</option>
            <option value="system">System (scheduled jobs)</option>
            {(staff.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
          </Select>
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">From<Input type="date" name="from" defaultValue={range.from} className="h-9 w-40" /></label>
        <label className="grid gap-1 text-xs text-muted-foreground">To<Input type="date" name="to" defaultValue={range.to} className="h-9 w-40" /></label>
        <Button type="submit" variant="outline" className="h-9">Apply</Button>
      </form>

      <Panel title={`${total} entr${total === 1 ? "y" : "ies"} · ${range.label}`}>
        {rows.length === 0 ? <Empty>No entries match.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2 font-normal">When</th>
                  <th className="px-4 py-2 font-normal">Who</th>
                  <th className="px-4 py-2 font-normal">What</th>
                  <th className="px-4 py-2 font-normal">Details</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const [a, ...verb] = r.action.split(".");
                  const via = (r.after as { via?: string } | null)?.via;
                  const href = sessionHref(r);
                  return (
                    <tr key={r.id} className="border-t border-border/70 align-top">
                      <td className="px-4 py-2.5 font-mono text-xs whitespace-nowrap nums">{fmtDateTime(r.at)}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">{r.actor_id ? name.get(r.actor_id) ?? "deleted user" : <span className="text-muted-foreground">System</span>}</td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Tag>{AREA[a] ?? a}</Tag>
                          <span>{verb.join(" ").replace(/_/g, " ")}</span>
                          {via === "web" && <span className="text-xs text-muted-foreground">(website)</span>}
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">{href ? <Link href={href} className="underline-offset-4 hover:underline">{about(r)}</Link> : about(r)}</div>
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        {changes(r.before, r.after, name).filter(([k]) => k !== "via").map(([k, v]) => (
                          <div key={k} className="max-w-md break-words"><span className="text-muted-foreground">{k}:</span> {v}</div>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {total > PAGE && (
        <nav className="mt-4 flex items-center justify-between text-sm">
          {page > 1 ? <Link href={pageHref(page - 1)} className="underline underline-offset-4">Newer</Link> : <span />}
          <span className="text-muted-foreground">Page {page} of {Math.ceil(total / PAGE)}</span>
          {page * PAGE < total ? <Link href={pageHref(page + 1)} className="underline underline-offset-4">Older</Link> : <span />}
        </nav>
      )}
    </>
  );
}
