"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, Select } from "@/components/field";
import { Panel } from "@/components/stat";
import { Tag } from "@/components/link-tabs";
import { csvToRecords } from "@/lib/csv";
import { importStudents, previewStudentImport, type ImportResult, type PreviewRow } from "../actions";

const TEMPLATE = "reg_number,full_name,email,programme,year,phone\n2022/BSE/002,Aline Uwase,aline.uwase@example.rw,Software Engineering,2,+250 788 111 222\n";

export function ImportForm({ courses }: { courses: { id: string; code: string; name: string }[] }) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [courseId, setCourseId] = useState("");
  const [results, setResults] = useState<ImportResult[] | null>(null);
  const [pending, start] = useTransition();

  const valid = preview?.filter((r) => r.row && r.errors.length === 0) ?? [];
  const invalid = (preview?.length ?? 0) - valid.length;

  async function onFile(file: File | undefined) {
    setPreview(null); setResults(null); setNotes([]);
    if (!file) return;
    if (file.size > 1_000_000) return void toast.error("That file is larger than 1 MB. Split it into smaller files.");
    setFileName(file.name);
    const { records, missing, unknownHeaders } = csvToRecords(await file.text());
    if (missing.length) return void toast.error(`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Download the template to see the expected header.`);
    setNotes(unknownHeaders.length ? [`Ignored column${unknownHeaders.length > 1 ? "s" : ""}: ${unknownHeaders.join(", ")}`] : []);
    start(async () => {
      try {
        const r = await previewStudentImport(records);
        if (!r.ok) return void toast.error(r.error);
        setPreview(r.data!);
      } catch {
        toast.error("Could not reach the server. Try again.");
      }
    });
  }

  function runImport() {
    start(async () => {
      try {
        const r = await importStudents(valid.map((v) => v.row!), courseId || null);
        if (!r.ok) return void toast.error(r.error);
        toast.success(r.message);
        setResults(r.data!);
        setPreview(null);
      } catch {
        toast.error("The connection dropped during the import. Check the People list before trying again: some students may already exist.");
      }
    });
  }

  if (results) {
    const created = results.filter((r) => r.status === "created").length;
    return (
      <Panel title={`${created} of ${results.length} students created`} action={<Link href="/admin/people?role=student" className={buttonVariants({ size: "sm" })}>Go to students</Link>}>
        <p className="px-4 pt-3 text-sm text-muted-foreground">Welcome emails with temporary passwords are being sent in the background. Next: assign cards and enroll fingerprints.</p>
        <ResultTable rows={results} />
      </Panel>
    );
  }

  return (
    <div className="grid gap-6">
      <Panel title="1. Choose the file">
        <div className="space-y-3 px-4 py-4 text-sm">
          <p className="text-muted-foreground">
            A CSV with a header row: <span className="font-mono text-xs text-foreground">reg_number, full_name, email</span> (required),{" "}
            <span className="font-mono text-xs text-foreground">programme, year, phone</span> (optional). From Excel: File → Save as → CSV.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <label className={buttonVariants({ variant: "outline" })}>
              {pending && !preview ? <Loader2 className="animate-spin" /> : null}
              Choose CSV file
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
            </label>
            {fileName && <span className="text-muted-foreground">{fileName}</span>}
            <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`} download="students-template.csv" className="text-muted-foreground underline underline-offset-4">Download the template</a>
          </div>
          {notes.map((n) => <p key={n} className="text-xs text-muted-foreground">{n}</p>)}
        </div>
      </Panel>

      {preview && (
        <Panel title={`2. Check ${preview.length} rows`} action={invalid ? <Tag tone="proxy">{invalid} with problems</Tag> : <Tag tone="ok">All rows look fine</Tag>}>
          <PreviewTable rows={preview} />
          <div className="flex flex-wrap items-end gap-4 border-t border-border px-4 py-4">
            <Field label="Also enroll them in (optional)" htmlFor="course" className="w-72">
              <Select id="course" value={courseId} onChange={(e) => setCourseId(e.target.value)} className="h-9">
                <option value="">No course</option>
                {courses.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
              </Select>
            </Field>
            <Button className="h-9" disabled={pending || valid.length === 0} onClick={runImport}>
              {pending && <Loader2 className="animate-spin" />}
              {pending ? `Creating ${valid.length} accounts…` : `Create ${valid.length} account${valid.length === 1 ? "" : "s"}`}
            </Button>
            {invalid > 0 && <p className="text-xs text-muted-foreground">Rows with problems are skipped. Fix them in the file and import it again later.</p>}
          </div>
        </Panel>
      )}
    </div>
  );
}

function PreviewTable({ rows }: { rows: PreviewRow[] }) {
  return (
    <div className="max-h-[28rem] overflow-auto">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-card">
          <tr className="text-left text-xs text-muted-foreground">
            <th className="px-4 py-2 font-normal">Line</th>
            <th className="px-4 py-2 font-normal">Reg number</th>
            <th className="px-4 py-2 font-normal">Name</th>
            <th className="px-4 py-2 font-normal">Email</th>
            <th className="px-4 py-2 font-normal">Check</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.line} className="border-t border-border/70 align-top">
              <td className="px-4 py-2 font-mono text-xs text-muted-foreground nums">{r.line}</td>
              <td className="px-4 py-2 font-mono text-xs">{r.row?.reg_number ?? r.values.reg_number}</td>
              <td className="px-4 py-2">{r.values.full_name}</td>
              <td className="px-4 py-2 text-muted-foreground">{r.row?.email ?? r.values.email}</td>
              <td className="px-4 py-2">{r.errors.length === 0 ? <Tag tone="ok">OK</Tag> : <span className="text-xs text-proxy">{r.errors.join("; ")}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ResultTable({ rows }: { rows: ImportResult[] }) {
  return (
    <div className="max-h-[28rem] overflow-auto">
      <table className="w-full text-sm">
        <tbody>
          {rows.map((r) => (
            <tr key={r.line} className="border-t border-border/70">
              <td className="px-4 py-2 font-mono text-xs text-muted-foreground nums">{r.line}</td>
              <td className="px-4 py-2 font-mono text-xs">{r.reg_number}</td>
              <td className="px-4 py-2">{r.full_name}</td>
              <td className="px-4 py-2">{r.status === "created" ? <Tag tone="ok">Created</Tag> : <span className="text-xs text-proxy">{r.error}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
