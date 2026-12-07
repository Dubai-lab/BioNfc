import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell";
import { requireRole } from "@/lib/auth";
import { PersonForm } from "../_components/person-form";
import { emptyPerson } from "../schema";

export const metadata: Metadata = { title: "Add person" };

export default async function NewPersonPage({ searchParams }: PageProps<"/admin/people/new">) {
  await requireRole("admin");
  const { role } = await searchParams;
  const r = role === "instructor" || role === "admin" ? role : "student";
  return (
    <>
      <p className="mb-2 text-sm"><Link href={`/admin/people?role=${r}`} className="text-muted-foreground underline-offset-4 hover:underline">People</Link></p>
      <PageHeader title="Add person" description="The person receives a welcome email with a temporary password and must choose their own at first sign-in." />
      <PersonForm initial={emptyPerson(r)} />
    </>
  );
}
