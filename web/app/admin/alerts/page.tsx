import type { Metadata } from "next";
import { AlertsList } from "@/components/alerts/alerts-list";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Alerts" };

export default async function AdminAlerts({ searchParams }: PageProps<"/admin/alerts">) {
  await requireRole("admin");
  return <AlertsList db={await getServerSupabase()} recipientId={null} basePath="/admin/alerts" sessionBase="/admin/sessions" sp={await searchParams} />;
}
