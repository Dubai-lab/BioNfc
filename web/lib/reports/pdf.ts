import "server-only";
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { formatInTimeZone } from "date-fns-tz";
import { TZ } from "@/lib/time";
import type { LineChart, Report } from "./common";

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

  if (report.chart) y = drawLineChart(doc, report.chart, M, y, Math.min(W - 2 * M, 480));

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

const hex = (c: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as [number, number, number];

/** Percent line chart: recessive grid, 2 pt lines, markers, names at the line ends, a legend. Returns the next y. */
function drawLineChart(doc: jsPDF, c: LineChart, x0: number, top: number, width: number): number {
  const H = doc.internal.pageSize.getHeight();
  if (top + 250 > H - 40) { doc.addPage(); top = 40; }
  doc.setFont("helvetica", "bold").setFontSize(11).setTextColor(20, 20, 20).text(safe(c.title), x0, top);

  const left = x0 + 34, right = x0 + width - 90, plotTop = top + 22, plotBottom = top + 192;
  const xs = c.series.flatMap((s) => s.points.map((p) => p.x));
  const xMin = Math.min(...xs), xMax = Math.max(...xs);
  const px = (x: number) => left + ((x - xMin) / (xMax - xMin || 1)) * (right - left);
  const py = (y: number) => plotBottom - y * (plotBottom - plotTop);

  doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(...MUTED);
  for (let g = 0; g <= 4; g++) {
    const v = g / 4;
    doc.setDrawColor(225, 222, 214).setLineWidth(0.5).line(left, py(v), right, py(v));
    doc.text(`${Math.round(v * 100)}%`, left - 6, py(v) + 2.5, { align: "right" });
  }
  for (const x of [...new Set(xs)]) doc.text(String(x), px(x), plotBottom + 11, { align: "center" });
  doc.text(safe(c.xLabel), (left + right) / 2, plotBottom + 24, { align: "center" });

  const ends: number[] = [];
  // last series first, so the first (the reference line) is drawn on top where they overlap
  for (const s of [...c.series].reverse()) {
    if (s.points.length === 0) continue;
    const col = hex(s.color);
    doc.setDrawColor(...col).setLineWidth(2);
    doc.setLineDashPattern(s.dashed ? [5, 3] : [], 0);
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1], b = s.points[i];
      doc.line(px(a.x), py(a.y), px(b.x), py(b.y));
    }
    doc.setLineDashPattern([], 0);
    doc.setFillColor(...col).setDrawColor(255, 255, 255).setLineWidth(1);
    for (const p of s.points) doc.circle(px(p.x), py(p.y), 2.6, "FD");
    // name at the line end, nudged apart when the two ends are close
    const last = s.points[s.points.length - 1];
    let ly = py(last.y) + 3;
    for (const e of ends) if (Math.abs(e - ly) < 10) ly = e + (ly >= e ? 10 : -10);
    ends.push(ly);
    doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(40, 40, 40).text(safe(s.name), px(last.x) + 6, ly);
  }

  // legend: a short line sample per series
  let lx = left;
  const ly = plotBottom + 40;
  for (const s of c.series) {
    doc.setDrawColor(...hex(s.color)).setLineWidth(2).setLineDashPattern(s.dashed ? [5, 3] : [], 0).line(lx, ly - 3, lx + 18, ly - 3);
    doc.setLineDashPattern([], 0);
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(40, 40, 40).text(safe(s.name), lx + 23, ly);
    lx += 23 + doc.getTextWidth(safe(s.name)) + 18;
  }
  doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(...MUTED).text(safe(c.yLabel), x0, plotTop - 8);
  return ly + 24;
}
