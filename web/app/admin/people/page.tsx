import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel } from "@/components/stat";
import { LinkTabs, Tag } from "@/components/link-tabs";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/field";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { cn, plural } from "@/lib/utils";

export const metadata: Metadata = { title: "People" };

const ROLES = { student: "Students", instructor: "Instructors", admin: "Administrators" } as const;
type RoleKey = keyof typeof ROLES;

type Row = {
  id: string;
  full_name: string;
  email: string;
  active: boolean;
  must_change_password: boolean;
  students: { reg_number: string; programme: string | null; year_of_study: number | null } | null;
  instructors: { staff_number: string; department: string | null } | null;
  cards: { uid: string; active: boolean }[];
  fingerprints: { device_id: string }[];
};

export default async function PeoplePage({ searchParams }: PageProps<"/admin/people">) {
  await requireRole("admin");
  const sp = await searchParams;
  const role: RoleKey = sp.role === "instructor" || sp.role === "admin" ? sp.role : "student";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 60) : "";
  const status = sp.status === "disabled" || sp.status === "all" ? sp.status : "active";

  const db = await getServerSupabase();
  let query = db
    .from("profiles")
    .select("id, full_name, email, active, must_change_password, students(reg_number, programme, year_of_study), instructors(staff_number, department), cards(uid, active), fingerprints(device_id)")
    .eq("role", role)
    .order("full_name")
    .limit(500);
  if (status !== "all") query = query.eq("active", status === "active");
  if (q) {
    const like = `%${q.replace(/[%_,()]/g, " ")}%`;
    // the reg / staff number lives in another table: find those ids first
    const [{ data: s }, { data: i }] = await Promise.all([
      db.from("students").select("profile_id").ilike("reg_number", like).limit(200),
      db.from("instructors").select("profile_id").ilike("staff_number", like).limit(200),
    ]);
    const ids = [...(s ?? []), ...(i ?? [])].map((r) => r.profile_id);
    query = query.or([`full_name.ilike.${like}`, `email.ilike.${like}`, ...(ids.length ? [`id.in.(${ids.join(",")})`] : [])].join(","));
  }

  const [list, counts, devices] = await Promise.all([
    query,
    Promise.all((Object.keys(ROLES) as RoleKey[]).map((r) => db.from("profiles").select("id", { count: "exact", head: true }).eq("role", r).eq("active", true))),
    db.from("devices").select("id", { count: "exact", head: true }),
  ]);
  if (list.error) throw new Error(list.error.message);
  const rows = (list.data ?? []) as unknown as Row[];
  const deviceCount = devices.count ?? 0;

  const href = (r: RoleKey) => `/admin/people?role=${r}`;
  const tabs = (Object.keys(ROLES) as RoleKey[]).map((r, i) => ({
    href: href(r),
    active: r === role,
    label: <>{ROLES[r]} <span className="text-muted-foreground nums">{counts[i].count ?? 0}</span></>,
  }));

  return (
    <>
      <PageHeader
        title="People"
        description="Accounts, cards and fingerprints. New accounts get a welcome email with a temporary password."
        actions={
          <div className="flex gap-2">
            <Link href="/admin/people/import" className={buttonVariants({ variant: "outline" })}>Import students (CSV)</Link>
            <Link href={`/admin/people/new?role=${role}`} className={buttonVariants()}>Add person</Link>
          </div>
        }
      />
      <LinkTabs tabs={tabs} />

      <form className="mt-5 flex flex-wrap items-center gap-2" action="/admin/people">
        <input type="hidden" name="role" value={role} />
        <Input name="q" defaultValue={q} placeholder={role === "student" ? "Name, email or reg number" : role === "instructor" ? "Name, email or staff number" : "Name or email"} className="h-9 w-72" aria-label="Search" />
        <Select name="status" defaultValue={status} className="h-9 w-36" aria-label="Status">
          <option value="active">Active</option>
          <option value="disabled">Disabled</option>
          <option value="all">All</option>
        </Select>
        <button type="submit" className={buttonVariants({ variant: "outline", className: "h-9" })}>Search</button>
        {(q || status !== "active") && <Link href={href(role)} className="text-sm text-muted-foreground underline-offset-4 hover:underline">Clear</Link>}
      </form>

      <Panel title={plural(rows.length, ROLES[role].slice(0, -1).toLowerCase(), ROLES[role].toLowerCase())} className="mt-5">
        {rows.length === 0 ? (
          <Empty>{q ? "Nobody matches that search." : `No ${ROLES[role].toLowerCase()} yet.`}</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2 font-normal">Name</th>
                  {role !== "admin" && <th className="px-4 py-2 font-normal">{role === "student" ? "Reg number" : "Staff number"}</th>}
                  {role === "student" && <th className="hidden px-4 py-2 font-normal md:table-cell">Programme</th>}
                  {role === "instructor" && <th className="hidden px-4 py-2 font-normal md:table-cell">Department</th>}
                  <th className="px-4 py-2 font-normal">Card</th>
                  <th className="px-4 py-2 font-normal">Fingerprint</th>
                  <th className="px-4 py-2 font-normal" />
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const card = p.cards.find((c) => c.active);
                  const prints = p.fingerprints.length;
                  return (
                    <tr key={p.id} className={cn("border-t border-border/70", !p.active && "text-muted-foreground")}>
                      <td className="px-4 py-2.5">
                        <Link href={`/admin/people/${p.id}`} className="font-medium underline-offset-4 hover:underline">{p.full_name}</Link>
                        <div className="text-xs text-muted-foreground">{p.email}</div>
                      </td>
                      {role !== "admin" && <td className="px-4 py-2.5 font-mono text-xs nums">{p.students?.reg_number ?? p.instructors?.staff_number ?? "—"}</td>}
                      {role === "student" && (
                        <td className="hidden px-4 py-2.5 text-muted-foreground md:table-cell">
                          {p.students?.programme ?? "—"}{p.students?.year_of_study ? `, year ${p.students.year_of_study}` : ""}
                        </td>
                      )}
                      {role === "instructor" && <td className="hidden px-4 py-2.5 text-muted-foreground md:table-cell">{p.instructors?.department ?? "—"}</td>}
                      <td className="px-4 py-2.5">{card ? <span className="font-mono text-xs nums">{card.uid}</span> : <Tag tone="late">No card</Tag>}</td>
                      <td className="px-4 py-2.5">
                        {prints === 0 ? <Tag tone="late">Not enrolled</Tag> : <span className="text-xs">{deviceCount > 1 ? `${prints} of ${deviceCount} devices` : "Enrolled"}</span>}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex justify-end gap-1.5">
                          {!p.active && <Tag>Disabled</Tag>}
                          {p.active && p.must_change_password && <Tag>Temporary password</Tag>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
