"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select } from "@/components/field";
import { createPerson, updatePerson } from "../actions";
import { DEPARTMENTS, emptyPerson, personSchema, type PersonValues } from "../schema";

export type { PersonValues };

/** Add (no id) or edit (id) one person. The role can only be chosen when adding. */
export function PersonForm({ id, initial }: { id?: string; initial: PersonValues }) {
  const [v, setV] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<{ id: string; tempPassword: string; emailed: boolean; loginId: string; name: string } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const set = (k: keyof PersonValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const check = personSchema.safeParse(v);
    if (!check.success) {
      setErrors(Object.fromEntries(check.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    start(async () => {
      try {
        if (id) {
          const r = await updatePerson(id, v);
          if (!r.ok) return void toast.error(r.error);
          toast.success(r.message ?? "Saved.");
          router.refresh();
        } else {
          const r = await createPerson(v);
          if (!r.ok) return void toast.error(r.error);
          toast.success(r.message ?? "Account created.");
          setCreated({ ...r.data!, name: v.full_name });
        }
      } catch {
        toast.error("Could not reach the server. Check your connection and try again.");
      }
    });
  }

  if (created) {
    return (
      <div className="max-w-xl rounded-md border border-border bg-card p-5">
        <h2 className="font-medium">{created.name} can now sign in</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {created.emailed ? "The welcome email has been sent. " : "The welcome email is queued. "}
          If it doesn&apos;t arrive, give this temporary password in person. It is shown only now, and must be changed at first sign-in.
        </p>
        {v.role !== "admin" && (
          <p className="mt-4 text-sm">
            {v.role === "student" ? "Registration number" : "Staff number"} <span className="ml-1 rounded-md border border-border bg-muted px-2 py-1 font-mono select-all">{created.loginId}</span>
            <span className="ml-2 text-muted-foreground">also used to sign in</span>
          </p>
        )}
        <p className="mt-4 inline-block rounded-md border border-border bg-muted px-3 py-2 font-mono text-lg tracking-wide select-all">{created.tempPassword}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link href={`/admin/people/${created.id}`} className={buttonVariants()}>Assign card and fingerprint</Link>
          <Button variant="outline" onClick={() => { setCreated(null); setV(emptyPerson(v.role)); }}>Add another</Button>
        </div>
      </div>
    );
  }

  const err = (k: string) => (errors[k] ? <span className="text-destructive">{errors[k]}</span> : undefined);

  return (
    <form onSubmit={submit} className="grid max-w-2xl gap-5" noValidate>
      {!id && (
        <Field label="Role" htmlFor="role">
          <Select id="role" value={v.role} onChange={set("role")} className="h-9 w-56">
            <option value="student">Student</option>
            <option value="instructor">Instructor</option>
            <option value="admin">Administrator</option>
          </Select>
        </Field>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Full name" htmlFor="full_name" hint={err("full_name") ?? "As it should appear on the LCD, e.g. Jean Mugisha"}>
          <Input id="full_name" value={v.full_name} onChange={set("full_name")} className="h-9" aria-invalid={!!errors.full_name} autoComplete="off" />
        </Field>
        <Field label="Email" htmlFor="email" hint={err("email") ?? "Login, welcome email and password resets"}>
          <Input id="email" type="email" value={v.email} onChange={set("email")} className="h-9" aria-invalid={!!errors.email} autoComplete="off" />
        </Field>
      </div>

      {v.role === "student" && (
        <div className="grid gap-5 sm:grid-cols-[1fr_1fr_8rem]">
          <Field label="Registration number" htmlFor="reg_number" hint={id ? "Also used to sign in. It cannot be changed." : "Given automatically, e.g. 2026/BSE/001"}>
            <Input id="reg_number" value={id ? v.reg_number : "Assigned automatically"} readOnly disabled className="h-9 font-mono" />
          </Field>
          <Field label="Programme" htmlFor="programme" hint={err("programme")}>
            <ListSelect id="programme" value={v.programme} onChange={set("programme")} placeholder="Choose a programme" invalid={!!errors.programme} />
          </Field>
          <Field label="Year" htmlFor="year_of_study" hint={err("year_of_study")}>
            <Input id="year_of_study" inputMode="numeric" value={v.year_of_study} onChange={set("year_of_study")} className="h-9" aria-invalid={!!errors.year_of_study} />
          </Field>
        </div>
      )}
      {v.role === "instructor" && (
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Staff number" htmlFor="staff_number" hint={id ? "Also used to sign in. It cannot be changed." : "Given automatically when you create the account"}>
            <Input id="staff_number" value={id ? v.staff_number : "Assigned automatically"} readOnly disabled className="h-9 font-mono" />
          </Field>
          <Field label="Department" htmlFor="department" hint={err("department")}>
            <ListSelect id="department" value={v.department} onChange={set("department")} placeholder="Choose a department" invalid={!!errors.department} />
          </Field>
        </div>
      )}

      <Field label="Phone (optional)" htmlFor="phone" hint={err("phone")} className="sm:w-1/2">
        <Input id="phone" type="tel" value={v.phone} onChange={set("phone")} placeholder="+250 788 000 000" className="h-9" aria-invalid={!!errors.phone} />
      </Field>

      <div className="flex gap-2">
        <Button type="submit" disabled={pending} className="h-9">
          {pending && <Loader2 className="animate-spin" />}
          {id ? "Save changes" : "Create account"}
        </Button>
        {!id && <Link href={`/admin/people?role=${v.role}`} className={buttonVariants({ variant: "ghost", className: "h-9" })}>Cancel</Link>}
      </div>
    </form>
  );
}

/** Department / programme drop-down. A saved value no longer in the list still shows, so editing doesn't hide it. */
function ListSelect({ id, value, onChange, placeholder, invalid }: { id: string; value: string; onChange: React.ChangeEventHandler<HTMLSelectElement>; placeholder: string; invalid: boolean }) {
  return (
    <Select id={id} value={value} onChange={onChange} className="h-9" aria-invalid={invalid}>
      <option value="" disabled>{placeholder}</option>
      {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
      {value && !(DEPARTMENTS as readonly string[]).includes(value) && <option value={value}>{value}</option>}
    </Select>
  );
}
