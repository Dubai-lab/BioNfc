import "server-only";
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { formatInTimeZone } from "date-fns-tz";
import { TZ } from "@/lib/time";
import type { Report } from "./common";

const GREEN: [number, number, number] = [29, 77, 62];
const MUTED: [number, number, number] = [110, 110, 104];

/** The standard PDF fonts only cover Windows-1252; replace anything else so text never disappears. */
const safe = (v: unknown) =>
  String(v ?? "").replace(/[^\x20-\x7E -ÿ–—‘’“”…€]/g, (c) => ({ "→": "->", "✓": "ok" } as Record<string, string>)[c] ?? "?");

/** A4 report: title block, summary, every table, method notes, page numbers. */
export function renderReportPdf(report: Report, generatedAt = new Date()): ArrayBuffer {
  const wide = Math.max(...report.tables.map((t) => t.columns.length)) > 7;
  const doc = new jsPDF({ orientation: wide ? "landscape" : "portrait", unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const M = 40;

  doc.setFont("helvetica", "bold").setFontSize(9).setTextColor(...GREEN).text("BIOFRID ATTENDANCE", M, M);
  doc.setFont("times", "bold").setFontSize(18).setTextColor(20, 20, 20).text(safe(report.title), M, M + 24);
  doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(...MUTED);
  const desc = doc.splitTextToSize(safe(report.description), W - 2 * M);
  doc.text(desc, M, M + 42);
  let y = M + 42 + desc.length * 11 + 8;

  autoTable(doc, {
    startY: y,
    body: report.summary.map(([k, v]) => [safe(k), safe(v)]),
    theme: "plain",
    styles: { fontSize: 9, cellPadding: { top: 2, bottom: 2, left: 0, right: 12 } },
    columnStyles: { 0: { textColor: MUTED, cellWidth: 150 }, 1: { fontStyle: "bold" } },
    margin: { left: M, right: M },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 18;

  for (const t of report.tables) {
    if (y > doc.internal.pageSize.getHeight() - 120) { doc.addPage(); y = M; }
    doc.setFont("helvetica", "bold").setFontSize(11).setTextColor(20, 20, 20).text(safe(t.title), M, y);
    autoTable(doc, {
      startY: y + 6,
      head: [t.columns.map(safe)],
      body: t.rows.length ? t.rows.map((r) => r.map((c) => safe(c ?? ""))) : [[{ content: "No data in this period.", colSpan: t.columns.length }]],
      theme: "striped",
      styles: { fontSize: 8, cellPadding: 4, lineColor: [225, 222, 214], textColor: [30, 30, 30] },
      headStyles: { fillColor: GREEN, textColor: 255, fontStyle: "bold" },
      alternateRowStyles: { fillColor: [247, 245, 240] },
      columnStyles: Object.fromEntries((t.numeric ?? []).map((i) => [i, { halign: "right" as const }])),
      margin: { left: M, right: M, top: M },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 22;
  }

  if (report.notes?.length) {
    if (y > doc.internal.pageSize.getHeight() - 80) { doc.addPage(); y = M; }
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(...MUTED);
    for (const n of report.notes) {
      const lines = doc.splitTextToSize(safe(`• ${n}`), W - 2 * M);
      doc.text(lines, M, y);
      y += lines.length * 10 + 3;
    }
  }

  const pages = doc.getNumberOfPages();
  const stamp = `Generated ${formatInTimeZone(generatedAt, TZ, "EEE d MMM yyyy, HH:mm")} (Kigali)`;
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    const H = doc.internal.pageSize.getHeight();
    doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(...MUTED);
    doc.text(stamp, M, H - 20);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 20, { align: "right" });
  }
  return doc.output("arraybuffer");
}
