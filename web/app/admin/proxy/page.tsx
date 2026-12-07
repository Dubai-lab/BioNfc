import type { Metadata } from "next";
import { ProxyQueue } from "@/components/proxy-queue";
import { requireRole } from "@/lib/auth";
import { getServerSupabase } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Proxy review" };

export default async function ProxyPage({ searchParams }: PageProps<"/admin/proxy">) {
  await requireRole("admin");
  const sp = await searchParams;
  return (
    <ProxyQueue
      db={await getServerSupabase()}
      view={sp.view === "reviewed" ? "reviewed" : "pending"}
      basePath="/admin/proxy"
      description="Card taps where the fingerprint check failed. Confirm a proxy to count the class as absent, or clear it when it was the card owner."
      studentHref={(id) => `/admin/people/${id}`}
    />
  );
}
