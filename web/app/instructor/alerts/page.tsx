import type { Metadata } from "next";
import { AlertsList } from "@/components/alerts/alerts-list";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Alerts" };

export default async function InstructorAlerts({ searchParams }: PageProps<"/instructor/alerts">) {
  const me = await requireRole("instructor");
  return <AlertsList db={await getServerSupabase()} recipientId={me.id} basePath="/instructor/alerts" sessionBase="/instructor/sessions" sp={await searchParams} />;
}
