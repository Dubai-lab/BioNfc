import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SessionView } from "@/components/session/session-view";
import { requireRole } from "@/lib/auth";
import { getSessionData } from "@/lib/queries/session";
import { getServerSupabase } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Class session" };

export default async function InstructorSessionPage({ params }: PageProps<"/instructor/sessions/[id]">) {
  await requireRole("instructor");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const data = await getSessionData(await getServerSupabase(), id); // RLS: only the course's instructor sees it
  if (!data) notFound();
  return <SessionView data={data} backHref={`/instructor/courses/${data.courseId}`} backLabel="All sessions of this course" />;
}
