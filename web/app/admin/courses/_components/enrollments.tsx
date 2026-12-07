"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmButton } from "@/components/confirm-button";
import { Panel } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { runAction } from "@/lib/client/run-action";
import { enrollByRegNumbers, enrollStudents, unenrollStudent } from "../actions";

type Student = { id: string; full_name: string; reg_number: string; active: boolean };

const match = (s: Student, q: string) => !q || s.full_name.toLowerCase().includes(q) || s.reg_number.toLowerCase().includes(q);

export function Enrollments({ courseId, enrolled, others }: { courseId: string; enrolled: Student[]; others: Student[] }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<"pick" | "paste" | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [pickQ, setPickQ] = useState("");
  const [paste, setPaste] = useState("");
  const [pending, start] = useTransition();

  const shown = useMemo(() => enrolled.filter((s) => match(s, q.toLowerCase())), [enrolled, q]);
  const candidates = useMemo(() => others.filter((s) => s.active && match(s, pickQ.toLowerCase())), [others, pickQ]);

  const done = () => { setAdding(null); setPick(new Set()); setPaste(""); router.refresh(); };

  return (
    <Panel
      title={`Students (${enrolled.length})`}
      action={
        <div className="flex gap-1.5">
          <Button size="sm" variant={adding === "pick" ? "default" : "outline"} onClick={() => setAdding(adding === "pick" ? null : "pick")}>Add students</Button>
          <Button size="sm" variant={adding === "paste" ? "default" : "outline"} onClick={() => setAdding(adding === "paste" ? null : "paste")}>Paste reg numbers</Button>
        </div>
      }
    >
      {adding === "pick" && (
        <div className="border-b border-border bg-muted/40 px-4 py-3">
          <Input value={pickQ} onChange={(e) => setPickQ(e.target.value)} placeholder="Filter by name or reg number" className="h-8 w-full sm:w-72" aria-label="Filter students to add" />
          <div className="mt-2 max-h-64 overflow-y-auto rounded-md border border-border bg-card">
            {candidates.length === 0 ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">{others.length === 0 ? "Every student is already enrolled." : "No match."}</p>
            ) : (
              candidates.map((s) => (
                <label key={s.id} className="flex cursor-pointer items-center gap-3 border-t border-border/60 px-3 py-1.5 text-sm first:border-t-0 hover:bg-muted/50">
                  <input
                    type="checkbox"
                    className="accent-[var(--primary)]"
                    checked={pick.has(s.id)}
                    onChange={(e) => setPick((p) => { const n = new Set(p); if (e.target.checked) n.add(s.id); else n.delete(s.id); return n; })}
                  />
                  <span className="w-32 font-mono text-xs">{s.reg_number}</span>
                  <span>{s.full_name}</span>
                </label>
              ))
            )}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Button size="sm" disabled={pending || pick.size === 0} onClick={() => start(async () => { if (await runAction(() => enrollStudents(courseId, [...pick]))) done(); })}>
              {pending && <Loader2 className="animate-spin" />}Enroll {pick.size || ""} selected
            </Button>
            {candidates.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setPick(new Set(candidates.map((c) => c.id)))}>Select all {candidates.length}</Button>
            )}
          </div>
        </div>
      )}
      {adding === "paste" && (
        <div className="border-b border-border bg-muted/40 px-4 py-3">
          <Textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={4} placeholder={"2022/BSE/001\n2022/BSE/002\n…"} className="font-mono text-xs" aria-label="Registration numbers" />
          <p className="mt-1 text-xs text-muted-foreground">One per line, or separated by commas. Copy a column straight from Excel.</p>
          <Button size="sm" className="mt-2" disabled={pending || !paste.trim()} onClick={() => start(async () => { if (await runAction(() => enrollByRegNumbers(courseId, paste))) done(); })}>
            {pending && <Loader2 className="animate-spin" />}Enroll these students
          </Button>
        </div>
      )}

      {enrolled.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">Nobody is enrolled yet. Students who are not enrolled are refused at the reader (&quot;Not in this course&quot;).</p>
      ) : (
        <>
          {enrolled.length > 8 && (
            <div className="px-4 pt-3"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" className="h-8 w-56" aria-label="Filter enrolled students" /></div>
          )}
          <ul className="max-h-[26rem] overflow-y-auto py-1">
            {shown.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-4 py-1.5 text-sm">
                <span className="w-32 shrink-0 font-mono text-xs">{s.reg_number}</span>
                <Link href={`/admin/people/${s.id}`} className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">{s.full_name}</Link>
                {!s.active && <Tag>Disabled</Tag>}
                <ConfirmButton
                  variant="ghost"
                  title={`Remove ${s.full_name} from this course?`}
                  description={<p>Their past attendance stays in the reports. They can no longer check in to this course.</p>}
                  confirmLabel="Remove"
                  destructive
                  onConfirm={() => runAction(() => unenrollStudent(courseId, s.id)).then((ok) => (ok && router.refresh(), ok))}
                >
                  Remove
                </ConfirmButton>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}
