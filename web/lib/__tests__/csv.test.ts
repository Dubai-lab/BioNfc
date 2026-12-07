import { describe, expect, it } from "vitest";
import { csvToRecords, parseCsv, toCsv } from "../csv";

describe("CSV import", () => {
  it("reads quotes, escaped quotes, commas and newlines inside quotes, CRLF and a BOM", () => {
    const text = '﻿a,b\r\n"x, y","say ""hi"""\r\n"two\nlines",z\r\n';
    expect(parseCsv(text)).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["two\nlines", "z"]]);
  });

  it("accepts semicolons (Excel in some locales) and skips blank lines", () => {
    expect(parseCsv("a;b\n\n1;2\n")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("maps common header names and counts lines like the file", () => {
    const r = csvToRecords("Reg No,Name,E-mail,Program,Year,Notes\n2022/BSE/002,Aline Uwase,aline@x.rw,BSE,2,ok\n");
    expect(r.missing).toEqual([]);
    expect(r.unknownHeaders).toEqual(["Notes"]);
    expect(r.records).toEqual([{ line: 2, values: { reg_number: "2022/BSE/002", full_name: "Aline Uwase", email: "aline@x.rw", programme: "BSE", year_of_study: "2" } }]);
  });

  it("reports required columns that are missing", () => {
    expect(csvToRecords("name,phone\nA,1").missing).toEqual(["reg_number", "email"]);
  });
});

describe("toCsv", () => {
  it("quotes commas, quotes and newlines, and adds a BOM", () => {
    const out = toCsv([["name", "note"], ["Mugisha, Jean", 'said "hi"\nbye']]);
    expect(out).toBe('﻿name,note\r\n"Mugisha, Jean","said ""hi""\nbye"\r\n');
  });
  it("neutralises formulas but keeps numbers", () => {
    expect(toCsv([["=HYPERLINK(1)", "-5", -5, "@x", null]])).toBe("﻿'=HYPERLINK(1),'-5,-5,'@x,\r\n");
  });
  it("round-trips through the parser", () => {
    const rows = [["a", "b, c"], ["x\"y", "z"]];
    expect(parseCsv(toCsv(rows).slice(1))).toEqual(rows);
  });
});
