import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";
import { ImportForm } from "./import-form";

export const metadata: Metadata = { title: "Import students" };

export default async function ImportPage() {
  await requireRole("admin");
  const db = await getServerSupabase();
  const { data, error } = await db.from("courses").select("id, code, name").eq("active", true).order("code");
  if (error) throw new Error(error.message);
  return (
    <>
      <p className="mb-2 text-sm"><Link href="/admin/people?role=student" className="text-muted-foreground underline-offset-4 hover:underline">People</Link></p>
      <PageHeader title="Import students" description="Create many student accounts from a spreadsheet. Nothing is created until you have checked the rows." />
      <ImportForm courses={data ?? []} />
    </>
  );
}
