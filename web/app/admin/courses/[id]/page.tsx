import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/app-shell";
import { Panel } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { buttonVariants } from "@/components/ui/button";
import { requireRole } from "@/lib/auth";
import { hm, listInstructors, WEEKDAYS_LONG } from "@/lib/admin/queries";
import { SETTING_FIELDS } from "@/lib/admin/settings-fields";
import { getServerSupabase } from "@/lib/supabase/server";
import { fmtDate } from "@/lib/time";
import { SettingsForm } from "../../settings/_components/settings-form";
import { CourseForm } from "../_components/course-form";
import { DeleteCourse } from "../_components/delete-course";
import { Enrollments } from "../_components/enrollments";

export const metadata: Metadata = { title: "Course" };

type StudentRow = { reg_number: string; profiles: { id: string; full_name: string; active: boolean } };

export default async function CoursePage({ params }: PageProps<"/admin/courses/[id]">) {
  await requireRole("admin");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getServerSupabase();

  const [course, enrolled, students, slots, own, global, instructors, sessions] = await Promise.all([
    db.from("courses").select("id, code, name, instructor_id, active, created_at").eq("id", id).maybeSingle(),
    db.from("enrollments").select("student_id").eq("course_id", id),
    db.from("students").select("reg_number, profiles!inner(id, full_name, active)").order("reg_number"),
    db.from("timetable_slots").select("id, weekday, start_time, end_time, valid_from, valid_to, rooms(name)").eq("course_id", id).order("weekday").order("start_time"),
    db.from("settings").select("*").eq("course_id", id).maybeSingle(),
    db.from("settings").select("*").is("course_id", null).single(),
    listInstructors(db),
    db.from("class_sessions").select("id", { count: "exact", head: true }).eq("course_id", id),
  ]);
  for (const r of [course, enrolled, students, slots, own, global]) if (r.error) throw new Error(r.error.message);
  const c = course.data;
  if (!c) notFound();

  const ids = new Set((enrolled.data ?? []).map((e) => e.student_id));
  const all = ((students.data ?? []) as unknown as StudentRow[]).map((s) => ({ id: s.profiles.id, full_name: s.profiles.full_name, reg_number: s.reg_number, active: s.profiles.active }));
  const g = Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, global.data![f.key] as number]));
  const o = Object.fromEntries(SETTING_FIELDS.map((f) => [f.key, (own.data?.[f.key] as number | null) ?? null]));
  const label = `${c.code} ${c.name}`;

  return (
    <>
      <p className="mb-2 text-sm"><Link href="/admin/courses" className="text-muted-foreground underline-offset-4 hover:underline">Courses</Link></p>
      <PageHeader
        title={label}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {(sessions.count ?? 0) > 0 ? `${sessions.count} class sessions on record` : "No classes held yet"} · added {fmtDate(c.created_at)}
            {!c.active && <Tag>Inactive</Tag>}
          </span>
        }
      />

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title="Course">
          <div className="px-4 py-5">
            <CourseForm id={c.id} initial={{ code: c.code, name: c.name, instructor_id: c.instructor_id ?? "", active: c.active }} instructors={instructors} />
            {(sessions.count ?? 0) === 0 && <div className="mt-4 border-t border-border/70 pt-3"><DeleteCourse id={c.id} label={label} /></div>}
          </div>
        </Panel>

        <Panel title="Timetable" action={<Link href={`/admin/timetable?course=${c.id}`} className={buttonVariants({ size: "sm", variant: "outline" })}>Edit on the timetable</Link>}>
          {(slots.data ?? []).length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">Not on the timetable yet, so its classes can&apos;t be opened on a device.</p>
          ) : (
            <ul className="px-4 py-3 text-sm">
              {(slots.data ?? []).map((s) => (
                <li key={s.id} className="flex flex-wrap gap-x-3 py-1">
                  <span className="w-24">{WEEKDAYS_LONG[s.weekday]}</span>
                  <span className="font-mono nums">{hm(s.start_time)}–{hm(s.end_time)}</span>
                  <span className="text-muted-foreground">{(s.rooms as unknown as { name: string } | null)?.name}</span>
                  {(s.valid_from || s.valid_to) && <span className="text-xs text-muted-foreground">{s.valid_from ? fmtDate(s.valid_from) : "…"} to {s.valid_to ? fmtDate(s.valid_to) : "…"}</span>}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <div className="xl:col-span-2">
          <Enrollments courseId={c.id} enrolled={all.filter((s) => ids.has(s.id))} others={all.filter((s) => !ids.has(s.id))} />
        </div>

        <Panel title="Settings for this course" className="xl:col-span-2">
          <div id="settings" className="scroll-mt-20 px-4 py-5">
            <SettingsForm kind="course" courseId={c.id} initial={o} global={g} />
          </div>
        </Panel>
      </div>
    </>
  );
}
