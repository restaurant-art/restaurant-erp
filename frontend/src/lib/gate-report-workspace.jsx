import { useVestyReportSnapshot } from "./vesty-report-snapshot.js";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Download, FileBarChart, LogIn, LogOut, Printer, RefreshCw, Search, Truck } from "lucide-react";
import { loadAllGateReport, loadGateReport } from "./gate-pass-api.js";
import { gateStatus } from "./gate-pass.js";
import { GATE_REPORT_COLUMNS, gateReportBasis, gateReportDuration, gateReportRows, gateReportStatuses, gateReportTime } from "./gate-report.js";
import { downloadXlsx } from "./xlsx-workbook.js";
import "./gate-pass-workspace.css";
import "./gate-report-workspace.css";

function ReportTable({ records, zone }) {
  return <table className="gate-table gate-report-table"><thead><tr><th>Vehicle</th><th>Driver / company</th><th>Gate in</th><th>Gate out</th><th>Entry purpose</th><th>Exit purpose / reference</th><th>Time on premises</th><th>Status</th></tr></thead><tbody>
    {records.map((record) => <tr key={record.id}><td><strong>{record.vehicle_number}</strong><small>{record.vehicle_type}</small></td><td>{record.driver_name}<small>{record.driver_phone}</small><small>{record.supplier_name || "—"}</small></td>
      <td>{gateReportTime(record.entered_at, zone)}<small>{record.gate_in_number}</small></td><td>{gateReportTime(record.exit?.exited_at, zone)}<small>{record.exit?.gate_out_number || ""}</small></td>
      <td>{record.purpose}<small>{record.entered_by}</small></td><td>{record.exit?.purpose || "—"}<small>{record.exit?.document_number || ""}</small></td>
      <td>{gateReportDuration(record.duration_seconds)}{record.status !== "EXITED" && <small>Still inside</small>}</td><td><span className={`gate-status ${record.status === "EXITED" ? "exited" : record.status === "PENDING_APPROVAL" && !record.exit?.approved_at ? "pending" : "inside"}`}>{gateStatus(record)}</span></td></tr>)}
  </tbody></table>;
}

function PrintedReport({ data, store }) {
  return createPortal(<section className="gate-report-print" aria-label="Printable gate in and out report">
    <style media="print">{"@page { size: A4 landscape; margin: 10mm; }"}</style>
    <header><div><h1>{store?.name || "Vehicle register"}</h1><p>{[store?.branch, store?.address].filter(Boolean).join(" · ")}</p></div><div><h2>Gate In/Out Report</h2><p>{data.filters.from_date} to {data.filters.to_date}</p></div></header>
    <p>{gateReportBasis[data.filters.basis]} · {gateReportStatuses[data.filters.status]}{data.filters.query && ` · Search: ${data.filters.query}`} · {data.count} visits</p>
    <p>Gate ins: {data.summary.gate_ins} · Gate outs: {data.summary.gate_outs} · Still inside: {data.summary.inside} · Times: {data.timezone}</p>
    <ReportTable records={data.results} zone={data.timezone} /><footer>Generated {gateReportTime(data.generated_at, data.timezone)}</footer>
  </section>, document.body);
}

export function GateReportWorkspace({ storeId, store, onBack, notify = () => {} }) {
  const [filters, setFilters] = useState({ from_date: "", to_date: "", basis: "either", status: "all", query: "" });
  const [request, setRequest] = useState({ filters: {}, page: 1, revision: 0 });
  const [data, setData] = useState(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [exporting, setExporting] = useState(""), [printing, setPrinting] = useState(null);
  const operation = useRef(null), opener = useRef(null);
  useVestyReportSnapshot({ name: "Gate in / out", columns: GATE_REPORT_COLUMNS, rows: data ? gateReportRows(data.results, data.timezone) : [],
    totalRows: data?.count || 0, loading, error, period: data ? data.filters.from_date + " to " + data.filters.to_date + " (loaded page)" : "",
    applyRequest: request => { if (request.period && data && (data.filters.from_date !== request.period.from || data.filters.to_date !== request.period.to)) { const next = { ...filters, from_date: request.period.from, to_date: request.period.to }; setFilters(next); setRequest(current => ({ filters: next, page: 1, revision: current.revision + 1 })); return true; } return false; } });
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    loadGateReport(storeId, { ...request.filters, page: request.page, page_size: 20 }, controller.signal)
      .then((result) => { if (!controller.signal.aborted) { setData(result); setFilters((current) => !request.filters.from_date || Object.keys(current).every((key) => current[key] === request.filters[key]) ? result.filters : current); } })
      .catch((problem) => { if (!controller.signal.aborted) setError(problem.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [storeId, request]);
  useEffect(() => () => operation.current?.abort(), [storeId]);
  useEffect(() => {
    if (!printing) return;
    const finish = () => { setPrinting(null); opener.current?.focus(); };
    document.body.classList.add("printing-gate-report");
    window.addEventListener("afterprint", finish);
    const timer = window.setTimeout(() => window.print(), 120);
    return () => { clearTimeout(timer); window.removeEventListener("afterprint", finish); document.body.classList.remove("printing-gate-report"); };
  }, [printing]);
  const dirty = Boolean(data && Object.keys(filters).some((key) => filters[key] !== data.filters[key]));
  const disabled = loading || Boolean(exporting || printing || error || dirty || !data?.count || data?.store_id !== storeId);
  const update = (key, value) => setFilters((current) => ({ ...current, [key]: value }));
  const apply = (event) => {
    event.preventDefault();
    if (filters.from_date > filters.to_date) return setError("From date must be on or before To date.");
    setRequest((current) => ({ filters: { ...filters }, page: 1, revision: current.revision + 1 }));
  };
  async function exportReport(kind, event) {
    if (operation.current || disabled) return;
    const controller = new AbortController(); operation.current = controller; opener.current = event.currentTarget; setExporting(kind);
    try {
      const complete = await loadAllGateReport(storeId, data.filters, controller.signal);
      if (controller.signal.aborted) return;
      if (kind === "print") setPrinting(complete);
      else { downloadXlsx(`gate-in-out-${data.filters.from_date}-to-${data.filters.to_date}`, GATE_REPORT_COLUMNS, gateReportRows(complete.results, complete.timezone), "Gate In Out"); notify(`${complete.count} vehicle visits exported to Excel`); }
    } catch (problem) { if (!controller.signal.aborted) notify(problem.message || "Could not prepare the report. Please retry."); }
    finally { if (!controller.signal.aborted) { operation.current = null; setExporting(""); } }
  }
  return <section className="screen gate-pass-screen gate-report-screen">
    <div className="gate-page-head"><div className="gate-page-title"><span className="gate-title-icon"><FileBarChart size={24} /></span><div><small>INVENTORY / VEHICLE REGISTER</small><h2>Gate In/Out Report</h2><p>Review vehicle arrivals and departures for a selected date range.</p></div></div><div className="gate-actions"><button type="button" onClick={onBack}><ArrowLeft size={16} /> Back to Gate Pass</button><button type="button" onClick={() => setRequest((current) => ({ ...current, revision: current.revision + 1 }))} disabled={loading || Boolean(exporting)}><RefreshCw size={16} /> Refresh</button></div></div>
    <form className="gate-card gate-report-filters" aria-label="Gate report filters" onSubmit={apply}><div className="gate-form-grid">
      <label><span>From date</span><input type="date" value={filters.from_date} onChange={(event) => update("from_date", event.target.value)} required /></label>
      <label><span>To date</span><input type="date" min={filters.from_date || undefined} value={filters.to_date} onChange={(event) => update("to_date", event.target.value)} required /></label>
      <label><span>Date filter</span><select value={filters.basis} onChange={(event) => update("basis", event.target.value)}>{Object.entries(gateReportBasis).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label><span>Vehicle status</span><select value={filters.status} onChange={(event) => update("status", event.target.value)}>{Object.entries(gateReportStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    </div><div className="gate-report-filter-actions"><label className="gate-search"><Search size={17} /><input aria-label="Search gate report" maxLength={200} value={filters.query} onChange={(event) => update("query", event.target.value)} placeholder="Search vehicle, driver, company, gate pass or bill" /></label><button className="gate-primary" type="submit" disabled={loading || Boolean(exporting)}>Show report</button></div>{dirty && <p className="gate-report-caption">Apply filters to update the report.</p>}</form>
    {error && <div className="gate-error" role="alert">{error}</div>}
    {data && !error && <><div className="gate-metrics gate-report-metrics">{[[FileBarChart, "Vehicle visits", data.summary.visits], [LogIn, "Gate ins in range", data.summary.gate_ins], [LogOut, "Gate outs in range", data.summary.gate_outs], [Truck, "Still inside", data.summary.inside]].map(([Icon, label, value]) => <article key={label}><span><Icon size={20} /></span><div><small>{label}</small><strong>{value}</strong></div></article>)}</div>
      <section className="gate-card" aria-label="Gate movement report" aria-busy={loading}><header className="gate-card-head"><div><h3>Vehicle movements</h3><p>{data.filters.from_date} to {data.filters.to_date} · {gateReportBasis[data.filters.basis]} · {gateReportStatuses[data.filters.status]}</p><p>One row per vehicle visit · Times shown in {data.timezone}</p></div><div className="gate-actions"><button type="button" disabled={disabled} onClick={(event) => exportReport("excel", event)}><Download size={16} />{exporting === "excel" ? "Preparing Excel…" : "Export Excel"}</button><button type="button" disabled={disabled} onClick={(event) => exportReport("print", event)}><Printer size={16} />{exporting === "print" ? "Preparing print…" : "Print report"}</button></div></header>
        {loading ? <div className="gate-empty" role="status">Loading report…</div> : data.results.length ? <div className="gate-table-wrap" tabIndex={0} role="region" aria-label="Vehicle movements table"><ReportTable records={data.results} zone={data.timezone} /></div> : <div className="gate-empty"><FileBarChart size={28} /><strong>No vehicle movements found</strong><span>Try another date range, status or search.</span></div>}
        <footer className="gate-report-pagination"><span>{data.count ? `${(data.page - 1) * data.page_size + 1}–${Math.min(data.page * data.page_size, data.count)} of ${data.count} visits` : "0 visits"}</span><div className="gate-actions"><button type="button" disabled={loading || data.page <= 1 || dirty || Boolean(exporting)} onClick={() => setRequest((current) => ({ ...current, page: data.page - 1 }))}>Previous</button><button type="button" disabled={loading || !data.next_page || dirty || Boolean(exporting)} onClick={() => setRequest((current) => ({ ...current, page: data.next_page }))}>Next</button></div></footer>
        <p className="gate-report-caption">Excel and print include all visits matching the applied filters.</p>
      </section></>}
    {loading && !data && <div className="gate-card gate-empty" role="status">Loading report…</div>}
    {printing && <PrintedReport data={printing} store={store} />}
  </section>;
}
