import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Empty, Panel } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { requireRole } from "@/lib/auth";
import { hm, listInstructors, WEEKDAYS } from "@/lib/admin/queries";
import { getServerSupabase } from "@/lib/supabase/server";
import { cn, plural } from "@/lib/utils";
import { NewCourseButton } from "./_components/course-form";

export const metadata: Metadata = { title: "Courses" };

type Row = {
  id: string; code: string; name: string; active: boolean;
  instructors: { profiles: { full_name: string } } | null;
  enrollments: { count: number }[];
  timetable_slots: { weekday: number; start_time: string; end_time: string; rooms: { name: string } | null }[];
  /** one-to-one embed (settings.course_id is unique): an object or null, not an array */
  settings: { id: string } | null;
};

export default async function CoursesPage() {
  await requireRole("admin");
  const db = await getServerSupabase();
  const [courses, instructors] = await Promise.all([
    db.from("courses").select("id, code, name, active, instructors(profiles(full_name)), enrollments(count), timetable_slots(weekday, start_time, end_time, rooms(name)), settings(id)").order("code"),
    listInstructors(db),
  ]);
  if (courses.error) throw new Error(courses.error.message);
  const rows = (courses.data ?? []) as unknown as Row[];

  return (
    <>
      <PageHeader title="Courses" description="Each course has a keypad code, one instructor, enrolled students and weekly timetable slots." actions={<NewCourseButton instructors={instructors} />} />
      <Panel title={plural(rows.length, "course")}>
        {rows.length === 0 ? (
          <Empty>No courses yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2 font-normal">Course</th>
                  <th className="px-4 py-2 font-normal">Instructor</th>
                  <th className="px-4 py-2 font-normal">Students</th>
                  <th className="px-4 py-2 font-normal">Weekly slots</th>
                  <th className="px-4 py-2 font-normal" />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} className={cn("border-t border-border/70 align-top", !c.active && "text-muted-foreground")}>
                    <td className="px-4 py-2.5">
                      <Link href={`/admin/courses/${c.id}`} className="underline-offset-4 hover:underline">
                        <span className="font-mono text-xs text-muted-foreground">{c.code}</span> <span className="font-medium">{c.name}</span>
                      </Link>
                    </td>
                    <td className="px-4 py-2.5">{c.instructors?.profiles.full_name ?? <Tag tone="late">None</Tag>}</td>
                    <td className="px-4 py-2.5 nums">{c.enrollments[0]?.count ?? 0}</td>
                    <td className="px-4 py-2.5 text-xs">
                      {c.timetable_slots.length === 0 ? (
                        <Tag tone="late">Not on the timetable</Tag>
                      ) : (
                        [...c.timetable_slots].sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time)).map((s, i) => (
                          <div key={i} className="font-mono nums">{WEEKDAYS[s.weekday]} {hm(s.start_time)}–{hm(s.end_time)} <span className="font-sans text-muted-foreground">{s.rooms?.name}</span></div>
                        ))
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="flex justify-end gap-1.5">
                        {c.settings && <Tag>Own settings</Tag>}
                        {!c.active && <Tag>Inactive</Tag>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
