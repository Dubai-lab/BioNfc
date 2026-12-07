import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { Empty } from "@/components/stat";
import { LinkTabs } from "@/components/link-tabs";
import { requireRole } from "@/lib/auth";
import { hm } from "@/lib/admin/queries";
import { getServerSupabase } from "@/lib/supabase/server";
import { WeekGrid, type GridSlot } from "./_components/week-grid";

export const metadata: Metadata = { title: "Timetable" };

type Row = {
  id: string; course_id: string; room_id: string; weekday: number; start_time: string; end_time: string; valid_from: string | null; valid_to: string | null;
  courses: { code: string; name: string; active: boolean; instructors: { profiles: { full_name: string } } | null };
  rooms: { name: string };
};

export default async function TimetablePage({ searchParams }: PageProps<"/admin/timetable">) {
  await requireRole("admin");
  const sp = await searchParams;
  const db = await getServerSupabase();
  const [rooms, courses, slots] = await Promise.all([
    db.from("rooms").select("id, name, building").order("name"),
    db.from("courses").select("id, code, name, active").order("code"),
    db.from("timetable_slots").select("id, course_id, room_id, weekday, start_time, end_time, valid_from, valid_to, courses(code, name, active, instructors(profiles(full_name))), rooms(name)").order("start_time"),
  ]);
  for (const r of [rooms, courses, slots]) if (r.error) throw new Error(r.error.message);

  const roomList = rooms.data ?? [];
  const presetCourse = typeof sp.course === "string" && (courses.data ?? []).some((c) => c.id === sp.course) ? sp.course : null;
  const all = sp.room === "all";
  const roomId = all ? null : (roomList.find((r) => r.id === sp.room)?.id ?? roomList[0]?.id ?? null);

  const grid: GridSlot[] = ((slots.data ?? []) as unknown as Row[])
    .filter((s) => all || s.room_id === roomId)
    .map((s) => ({
      id: s.id, course_id: s.course_id, room_id: s.room_id, weekday: s.weekday, start: hm(s.start_time), end: hm(s.end_time),
      valid_from: s.valid_from, valid_to: s.valid_to, code: s.courses.code, name: s.courses.name, active: s.courses.active,
      instructor: s.courses.instructors?.profiles.full_name ?? null, room: s.rooms.name,
    }));

  const tabs = [
    ...roomList.map((r) => ({ href: `/admin/timetable?room=${r.id}`, label: r.name, active: !all && r.id === roomId })),
    ...(roomList.length > 1 ? [{ href: "/admin/timetable?room=all", label: "All rooms", active: all }] : []),
  ];

  return (
    <>
      <PageHeader title="Timetable" description="The weekly plan for each room. A class can only be opened on the room's device during its slot." />
      {roomList.length === 0 ? (
        <Empty>No rooms yet. <Link href="/admin/devices" className="underline">Add a room</Link> first.</Empty>
      ) : (
        <>
          {tabs.length > 1 && <LinkTabs tabs={tabs} className="mb-4" />}
          <WeekGrid
            slots={grid}
            courses={(courses.data ?? []).filter((c) => c.active).map((c) => ({ id: c.id, label: `${c.code} ${c.name}` }))}
            rooms={roomList.map((r) => ({ id: r.id, label: r.building ? `${r.name} (${r.building})` : r.name }))}
            roomId={roomId}
            presetCourse={presetCourse}
          />
        </>
      )}
    </>
  );
}
