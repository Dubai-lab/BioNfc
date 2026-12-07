import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SessionView } from "@/components/session/session-view";
import { requireRole } from "@/lib/auth";
import { getSessionData } from "@/lib/queries/session";
import { getServerSupabase } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Class session" };

export default async function AdminSessionPage({ params }: PageProps<"/admin/sessions/[id]">) {
  await requireRole("admin");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const data = await getSessionData(await getServerSupabase(), id);
  if (!data) notFound();
  return <SessionView data={data} backHref={`/admin/courses/${data.courseId}`} backLabel="Course" studentHref={(sid) => `/admin/people/${sid}`} />;
}
