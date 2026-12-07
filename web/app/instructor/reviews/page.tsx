import type { Metadata } from "next";
import { ProxyQueue } from "@/components/proxy-queue";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Proxy reviews" };

export default async function InstructorReviews({ searchParams }: PageProps<"/instructor/reviews">) {
  await requireRole("instructor");
  const sp = await searchParams;
  return (
    <ProxyQueue
      db={await getServerSupabase()} // RLS: only records of this instructor's sessions
      view={sp.view === "reviewed" ? "reviewed" : "pending"}
      basePath="/instructor/reviews"
      description="Students in your classes whose fingerprint check failed. Confirm a proxy to count the class as absent, or clear it when it was really the student (the admin can also decide)."
    />
  );
}
