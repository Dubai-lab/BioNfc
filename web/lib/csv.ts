/**
 * Small RFC 4180 CSV reader (quotes, "" escapes, commas/newlines inside quotes, CRLF, BOM).
 * Also accepts semicolons, which Excel uses in some locales.
 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

const ALIASES: Record<string, string[]> = {
  reg_number: ["reg_number", "reg number", "reg", "registration number", "registration", "reg no", "regno", "student id"],
  full_name: ["full_name", "full name", "name", "student name", "names"],
  email: ["email", "e-mail", "email address", "mail"],
  programme: ["programme", "program", "course of study", "department"],
  year_of_study: ["year_of_study", "year", "year of study", "level"],
  phone: ["phone", "phone number", "telephone", "tel", "mobile"],
};

/** Student import columns that must be present (registration numbers are generated, so a reg_number column is ignored). */
const REQUIRED = ["full_name", "email", "programme"];

/** Header row → known column names; data rows → objects. Lines are counted as in the file (header = 1). */
export function csvToRecords(text: string): { records: { line: number; values: Record<string, string> }[]; unknownHeaders: string[]; missing: string[] } {
  const rows = parseCsv(text);
  if (rows.length === 0) return { records: [], unknownHeaders: [], missing: [...REQUIRED] };
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, " "));
  const keys = header.map((h) => Object.entries(ALIASES).find(([, names]) => names.includes(h))?.[0] ?? null);
  const missing = REQUIRED.filter((k) => !keys.includes(k));
  const unknownHeaders = rows[0].filter((_, i) => !keys[i] && rows[0][i].trim());
  const records = rows.slice(1).map((r, i) => {
    const values: Record<string, string> = {};
    keys.forEach((k, j) => { if (k) values[k] = (r[j] ?? "").trim(); });
    return { line: i + 2, values };
  });
  return { records, unknownHeaders, missing };
}

/**
 * Rows → CSV text (RFC 4180, CRLF, with a UTF-8 BOM so Excel shows accents correctly).
 * Text cells starting with = + - @ get a leading apostrophe so a spreadsheet never runs them as formulas.
 */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return String(v);
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
