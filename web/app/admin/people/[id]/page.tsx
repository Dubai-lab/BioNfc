import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/app-shell";
import { Panel } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { fmtDate } from "@/lib/time";
import { AccountActions } from "../_components/account-actions";
import { Credentials, type Command, type DeviceOpt, type Print } from "../_components/credentials";
import { PersonForm, type PersonValues } from "../_components/person-form";

export const metadata: Metadata = { title: "Person" };

const ONLINE_MS = 2 * 60_000;
const ROLE = { admin: "Administrator", instructor: "Instructor", student: "Student" } as const;

export default async function PersonPage({ params }: PageProps<"/admin/people/[id]">) {
  const me = await requireRole("admin");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getServerSupabase();

  const [person, cards, prints, devices, commands, enrolled, teaches] = await Promise.all([
    db.from("profiles").select("id, role, full_name, email, phone, active, must_change_password, created_at, students(reg_number, programme, year_of_study), instructors(staff_number, department)").eq("id", id).maybeSingle(),
    db.from("cards").select("uid, active, assigned_at").eq("profile_id", id).eq("active", true).maybeSingle(),
    db.from("fingerprints").select("device_id, slot, enrolled_at").eq("profile_id", id),
    db.from("devices").select("id, name, active, last_seen_at").eq("active", true).order("name"),
    db.from("device_commands").select("id, type, status, device_id, created_at, completed_at, error, payload").eq("target_profile_id", id).order("created_at", { ascending: false }).limit(8),
    db.from("enrollments").select("courses(id, code, name)").eq("student_id", id),
    db.from("courses").select("id, code, name, active").eq("instructor_id", id).order("code"),
  ]);
  for (const r of [person, cards, prints, devices, commands, enrolled, teaches]) if (r.error) throw new Error(r.error.message);
  const p = person.data;
  if (!p) notFound();

  const st = p.students as unknown as { reg_number: string; programme: string | null; year_of_study: number | null } | null;
  const ins = p.instructors as unknown as { staff_number: string; department: string | null } | null;
  const initial: PersonValues = {
    role: p.role, full_name: p.full_name, email: p.email, phone: p.phone ?? "",
    reg_number: st?.reg_number ?? "", programme: st?.programme ?? "", year_of_study: st?.year_of_study ? String(st.year_of_study) : "",
    staff_number: ins?.staff_number ?? "", department: ins?.department ?? "",
  };
  const now = new Date().getTime();
  const deviceOpts: DeviceOpt[] = (devices.data ?? []).map((d) => ({ id: d.id, name: d.name, online: !!d.last_seen_at && now - new Date(d.last_seen_at).getTime() < ONLINE_MS }));
  const first = p.full_name.split(" ")[0];
  const courses = (enrolled.data ?? []).map((e) => e.courses as unknown as { id: string; code: string; name: string }).sort((a, b) => a.code.localeCompare(b.code));

  return (
    <>
      <p className="mb-2 text-sm"><Link href={`/admin/people?role=${p.role}`} className="text-muted-foreground underline-offset-4 hover:underline">People</Link></p>
      <PageHeader
        title={p.full_name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {ROLE[p.role as keyof typeof ROLE]}
            {st && <span className="font-mono text-xs">{st.reg_number}</span>}
            {ins && <span className="font-mono text-xs">{ins.staff_number}</span>}
            <span>· added {fmtDate(p.created_at)}</span>
            {!p.active && <Tag tone="proxy">Disabled</Tag>}
            {p.active && p.must_change_password && <Tag>Temporary password</Tag>}
          </span>
        }
      />

      <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="grid content-start gap-6">
          <Panel title="Details">
            <div className="px-4 py-5"><PersonForm id={p.id} initial={initial} /></div>
          </Panel>
          {p.role === "student" && (
            <Panel title="Courses">
              {courses.length === 0 ? (
                <p className="px-4 py-4 text-sm text-muted-foreground">Not enrolled in any course yet. Enroll students from a course page.</p>
              ) : (
                <ul className="px-4 py-3 text-sm">
                  {courses.map((c) => (
                    <li key={c.id} className="py-1"><Link href={`/admin/courses/${c.id}`} className="underline-offset-4 hover:underline"><span className="font-mono text-xs text-muted-foreground">{c.code}</span> {c.name}</Link></li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
          {p.role === "instructor" && (
            <Panel title="Teaches">
              {(teaches.data ?? []).length === 0 ? (
                <p className="px-4 py-4 text-sm text-muted-foreground">No courses yet. Choose the instructor on a course page.</p>
              ) : (
                <ul className="px-4 py-3 text-sm">
                  {(teaches.data ?? []).map((c) => (
                    <li key={c.id} className="py-1"><Link href={`/admin/courses/${c.id}`} className="underline-offset-4 hover:underline"><span className="font-mono text-xs text-muted-foreground">{c.code}</span> {c.name}</Link>{!c.active && <span className="text-muted-foreground"> (inactive)</span>}</li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
          <AccountActions id={p.id} firstName={first} active={p.active} self={p.id === me.id} />
        </div>

        <Credentials
          profileId={p.id}
          firstName={first}
          card={cards.data ? { uid: cards.data.uid, assigned_at: cards.data.assigned_at } : null}
          prints={(prints.data ?? []) as Print[]}
          devices={deviceOpts}
          initialCommands={(commands.data ?? []) as Command[]}
        />
      </div>
    </>
  );
}
