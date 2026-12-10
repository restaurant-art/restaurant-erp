import React, { useState } from "react";
import { Download, ExternalLink, ChevronLeft, ChevronRight, FileSpreadsheet } from "lucide-react";
import { downloadReportTable } from "./report-columns.js";
import { incompleteSnapshot, sectionRows, spreadsheetColumn, vestyExportTable } from "./vesty-report-export.js";

function ReportSheet({ section }) {
  const [page, setPage] = useState(0);
  const rows = sectionRows(section), pageSize = 25;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages - 1), start = current * pageSize;
  return <section className="vesty-sheet">
    <div className="vesty-sheet-caption"><strong>{section.section || section.name}</strong><small>{section.period} · {section.totalRows} rows</small></div>
    <dl className="vesty-report-totals">{Object.entries(section.totals).filter(([index, value]) => section.columns[index] && value !== "TOTAL" && value !== "").map(([index, value]) => <div key={index}><dt>{section.columns[index]}</dt><dd>{value}</dd></div>)}</dl>
    <div className="vesty-report-table" tabIndex={0} role="region" aria-label={`${section.name} spreadsheet`}><table>
      <thead><tr className="vesty-sheet-letters"><th aria-label="Row number" />{section.columns.map((_, i) => <th key={i}>{spreadsheetColumn(i)}</th>)}</tr><tr><th className="vesty-row-number">#</th>{section.columns.map((column, i) => <th key={i}>{column}</th>)}</tr></thead>
      <tbody>{rows.slice(start, start + pageSize).map((row, i) => <tr key={start + i}><th scope="row" className="vesty-row-number">{start + i + 1}</th>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
      {Object.keys(section.totals).length > 0 && <tfoot><tr><th className="vesty-row-number">Σ</th>{section.columns.map((_, i) => <td key={i}>{section.totals[i] ?? ""}</td>)}</tr></tfoot>}
    </table></div>
    {!rows.length && <small>No records match the report filters.</small>}
    <div className="vesty-sheet-pager"><small>{rows.length ? `${start + 1}–${Math.min(start + pageSize, rows.length)} of ${rows.length} loaded rows` : "0 rows"}</small><button type="button" aria-label="Previous report rows" disabled={!current} onClick={() => setPage(current - 1)}><ChevronLeft size={14} /></button><span>{current + 1} / {pages}</span><button type="button" aria-label="Next report rows" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}><ChevronRight size={14} /></button></div>
    {section.totalRows > rows.length && <small>Only loaded rows are included. Open the full report to export all {section.totalRows} rows.</small>}
  </section>;
}

export function VestyReportCard({ snapshot, branch, onOpen }) {
  const [notice, setNotice] = useState("");
  const partial = incompleteSnapshot(snapshot);
  const download = format => {
    try {
      const filename = `vesty-${(snapshot.name || "report").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${(snapshot.asOf || new Date().toISOString()).slice(0, 10)}`;
      downloadReportTable(format, vestyExportTable(snapshot, branch), filename);
      setNotice(`${format} download prepared${partial ? " (loaded rows only)" : ""}.`);
    } catch { setNotice("Download could not be prepared. Please try again or open the full report."); }
  };
  return <div className="vesty-report-card">
    <div className="vesty-report-toolbar"><span><FileSpreadsheet size={16} />Report worksheet</span><div><button type="button" onClick={() => download("Excel")}><Download size={14} />{partial ? "Excel · loaded rows" : "Download Excel"}</button><button type="button" onClick={() => download("CSV")}>CSV</button></div></div>
    {snapshot.sections.map((section, i) => <ReportSheet key={i} section={section} />)}
    <div className="vesty-report-actions"><small role="status">{notice || "Downloads include the saved figures, period and totals."}</small><button type="button" onClick={onOpen}>Open full report <ExternalLink size={13} /></button></div>
  </div>;
}
