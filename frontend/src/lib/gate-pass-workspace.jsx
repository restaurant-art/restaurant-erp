import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Check, Clock, FileBarChart, LogIn, LogOut, Plus, Printer, RefreshCw, Search, Truck, X } from "lucide-react";
import { createGateVisit, loadGateVisits, updateGateMovement } from "./gate-pass-api.js";
import { entryPurposes, exitPurposes, filterGateVisits, gateEntryPayload, gateExitPayload, gateStatus, restrictedExits, vehicleTypes, wasteExits } from "./gate-pass.js";
import { unitLabel } from "./unit-display.js";
import { GateReportWorkspace } from "./gate-report-workspace.jsx";
import "./gate-pass-workspace.css";

const entryDraft = () => ({ vehicle_number: "", vehicle_type: "Truck", driver_name: "", driver_phone: "", supplier_name: "", purpose: "Purchase Delivery", material: "", quantity: "", unit: "", remarks: "", bills: [] });
const exitDraft = () => ({ purpose: "Empty Vehicle", material: "", document_number: "", quantity: "", unit: "", destination: "", waste_type: "", amount: "", remarks: "" });
const time = (value) => value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—";
const statusClass = (record) => record.status === "EXITED" ? "exited" : record.status === "PENDING_APPROVAL" && !record.exit?.approved_at ? "pending" : "inside";

function GateDialog({ record, onClose, onPrint }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = ref.current;
    dialog.showModal();
    return () => { dialog.close(); if (opener?.isConnected) opener.focus(); };
  }, []);
  const outgoing = record.exit;
  return <dialog ref={ref} className="gate-dialog" aria-label="Vehicle entry details" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header><div><span>{record.gate_in_number}</span><h3>{record.vehicle_number}</h3></div><button type="button" aria-label="Close vehicle details" onClick={onClose}><X size={18} /></button></header>
    <div className="gate-detail-body"><span className={`gate-status ${statusClass(record)}`}>{gateStatus(record)}</span>
      <dl className="gate-details"><div><dt>Entry time</dt><dd>{time(record.entered_at)}</dd></div><div><dt>Recorded by</dt><dd>{record.entered_by}</dd></div><div><dt>Vehicle type</dt><dd>{record.vehicle_type}</dd></div><div><dt>Driver</dt><dd>{record.driver_name}</dd></div><div><dt>Phone</dt><dd>{record.driver_phone || "—"}</dd></div><div><dt>Supplier / company</dt><dd>{record.supplier_name || "—"}</dd></div><div><dt>Entry purpose</dt><dd>{record.purpose}</dd></div><div><dt>Material / quantity</dt><dd>{[record.material, record.quantity !== null && record.quantity !== undefined ? `${record.quantity} ${unitLabel(record.unit)}` : ""].filter(Boolean).join(" · ") || "—"}</dd></div></dl>
      {record.remarks && <p className="gate-remarks">{record.remarks}</p>}
      {record.bills?.length > 0 && <><h4>Bill references</h4><ul className="gate-bill-list">{record.bills.map((bill, index) => <li key={index}><strong>{bill.number}</strong><span>{bill.bill_date || ""}{bill.amount !== null ? ` · ₹${bill.amount}` : ""}</span></li>)}</ul></>}
      {outgoing && <><h4>Exit details</h4><dl className="gate-details"><div><dt>Gate out number</dt><dd>{outgoing.gate_out_number}</dd></div><div><dt>Exit purpose</dt><dd>{outgoing.purpose}</dd></div><div><dt>Exit time</dt><dd>{time(outgoing.exited_at)}</dd></div><div><dt>Approved at</dt><dd>{time(outgoing.approved_at)}</dd></div><div><dt>Bill / challan</dt><dd>{outgoing.document_number || "—"}</dd></div><div><dt>Destination</dt><dd>{outgoing.destination || "—"}</dd></div><div><dt>Material / quantity</dt><dd>{[outgoing.material, outgoing.quantity !== null ? `${outgoing.quantity} ${unitLabel(outgoing.unit)}` : ""].filter(Boolean).join(" · ") || "—"}</dd></div><div><dt>Waste type / amount</dt><dd>{[outgoing.waste_type, outgoing.amount !== null ? `₹${outgoing.amount}` : ""].filter(Boolean).join(" · ") || "—"}</dd></div></dl>{outgoing.remarks && <p className="gate-remarks">{outgoing.remarks}</p>}</>}
    </div><footer><button type="button" onClick={onClose}>Close</button><button type="button" className="gate-primary" onClick={() => { onClose(); onPrint(record); }}><Printer size={16} /> Print gate pass</button></footer>
  </dialog>;
}

function GatePassPrint({ record, store }) {
  const outgoing = record.exit;
  return createPortal(<section className="gate-print-page" aria-label="Printable vehicle gate pass">
    <style media="print">{"@page { size: A4 portrait; margin: 14mm; }"}</style>
    <header><div><h1>{store?.name || "Vehicle Gate Pass"}</h1><p>{store?.branch || ""}</p><p>{store?.address || ""}</p></div><div><h2>VEHICLE GATE PASS</h2><p>{record.gate_in_number}</p><p>{gateStatus(record)}</p></div></header>
    <h3>{record.vehicle_number}</h3>
    <dl><div><dt>Vehicle type</dt><dd>{record.vehicle_type}</dd></div><div><dt>Driver name / phone</dt><dd>{record.driver_name} {record.driver_phone && ` / ${record.driver_phone}`}</dd></div><div><dt>Supplier / company</dt><dd>{record.supplier_name || "—"}</dd></div><div><dt>Entry purpose</dt><dd>{record.purpose}</dd></div><div><dt>Entry date & time</dt><dd>{time(record.entered_at)}</dd></div><div><dt>Recorded by</dt><dd>{record.entered_by}</dd></div><div><dt>Material</dt><dd>{record.material || "—"}</dd></div><div><dt>Quantity</dt><dd>{record.quantity ?? "—"} {unitLabel(record.unit)}</dd></div></dl>
    {record.bills?.length > 0 && <><h4>Bill references</h4><table><thead><tr><th>Bill number</th><th>Date</th><th>Amount</th></tr></thead><tbody>{record.bills.map((bill, index) => <tr key={index}><td>{bill.number}</td><td>{bill.bill_date || "—"}</td><td>{bill.amount === null ? "—" : `₹${bill.amount}`}</td></tr>)}</tbody></table></>}
    {record.remarks && <p>Entry remarks · {record.remarks}</p>}
    {outgoing && <><h4>Vehicle exit</h4><dl><div><dt>Gate out number</dt><dd>{outgoing.gate_out_number}</dd></div><div><dt>Purpose</dt><dd>{outgoing.purpose}</dd></div><div><dt>Bill / challan</dt><dd>{outgoing.document_number || "—"}</dd></div><div><dt>Destination</dt><dd>{outgoing.destination || "—"}</dd></div><div><dt>Material / quantity</dt><dd>{outgoing.material || "—"} {outgoing.quantity ?? ""} {unitLabel(outgoing.unit)}</dd></div><div><dt>Waste type / amount</dt><dd>{outgoing.waste_type || "—"} {outgoing.amount !== null ? `₹${outgoing.amount}` : ""}</dd></div><div><dt>Exit date & time</dt><dd>{time(outgoing.exited_at)}</dd></div><div><dt>Approval date & time</dt><dd>{time(outgoing.approved_at)}</dd></div></dl>{outgoing.remarks && <p>Exit remarks · {outgoing.remarks}</p>}</>}
    <footer><span>Driver signature</span><span>Security signature</span><span>Authorized signature</span></footer>
  </section>, document.body);
}

export function GatePassWorkspace({ storeId, store, notify = () => {} }) {
  const [data, setData] = useState(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [query, setQuery] = useState(""), [filter, setFilter] = useState("All"), [mode, setMode] = useState("");
  const [exitQuery, setExitQuery] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const [draft, setDraft] = useState(entryDraft), [outDraft, setOutDraft] = useState(exitDraft), [activeId, setActiveId] = useState("");
  const [detailId, setDetailId] = useState(""), [printing, setPrinting] = useState(null), [busy, setBusy] = useState(false), [formError, setFormError] = useState("");
  const mounted = useRef(false), operation = useRef(false), printButton = useRef(null);
  const reload = useCallback(async (signal) => {
    setLoading(true); setError("");
    try { const result = await loadGateVisits(storeId, signal); if (mounted.current && !signal?.aborted) setData(result); }
    catch (problem) { if (mounted.current && !signal?.aborted) setError(problem.message); }
    finally { if (mounted.current && !signal?.aborted) setLoading(false); }
  }, [storeId]);
  useEffect(() => { mounted.current = true; const controller = new AbortController(); reload(controller.signal); return () => { mounted.current = false; controller.abort(); }; }, [reload]);
  useEffect(() => {
    if (!printing) return;
    const finish = () => { setPrinting(null); printButton.current?.focus(); };
    document.body.classList.add("printing-gate-pass");
    window.addEventListener("afterprint", finish);
    const timer = window.setTimeout(() => window.print(), 120);
    return () => { clearTimeout(timer); window.removeEventListener("afterprint", finish); document.body.classList.remove("printing-gate-pass"); };
  }, [printing]);
  const permissions = data?.permissions || {};
  const records = data?.visits || [];
  const active = records.find((record) => record.id === activeId);
  const detail = records.find((record) => record.id === detailId);
  const shown = filterGateVisits(records, query, filter);
  const exitVehicles = filterGateVisits(records, exitQuery, "Inside");
  const update = (field, value) => { setDraft((current) => ({ ...current, [field]: value })); setFormError(""); };
  const updateOut = (field, value) => { setOutDraft((current) => ({ ...current, [field]: value })); setFormError(""); };
  const close = () => { setMode(""); setActiveId(""); setFormError(""); };
  const openExit = (record) => {
    if (!permissions.exit || record.status === "EXITED") return;
    setActiveId(record.id); setOutDraft(exitDraft()); setFormError(""); setMode("exit");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const merge = (record) => setData((current) => {
    const previous = current.visits.find((entry) => entry.id === record.id);
    const summary = { ...current.summary };
    if (!previous) { summary.inside += 1; summary.entries_today += 1; }
    if (previous?.status !== "EXITED" && record.status === "EXITED") { summary.inside -= 1; summary.exits_today += 1; }
    return { ...current, summary, visits: [record, ...current.visits.filter((entry) => entry.id !== record.id)] };
  });
  async function save(event) {
    event.preventDefault();
    if (operation.current || !permissions.entry) return;
    operation.current = true; setBusy(true); setFormError("");
    try { const record = await createGateVisit(gateEntryPayload(draft, storeId)); if (mounted.current) { merge(record); setDraft(entryDraft()); close(); notify(`${record.vehicle_number} entry recorded`); } }
    catch (problem) { if (mounted.current) { setFormError(problem.message); reload(); } }
    finally { operation.current = false; if (mounted.current) setBusy(false); }
  }
  async function move(action, event) {
    event?.preventDefault();
    if (operation.current || !active || !(action === "approve" ? permissions.approve : permissions.exit)) return;
    operation.current = true; setBusy(true); setFormError("");
    try { const record = await updateGateMovement(active.id, action, action === "request-exit" ? gateExitPayload(outDraft, storeId) : { store_id: storeId }); if (mounted.current) { merge(record); if (action === "confirm") close(); notify(action === "confirm" ? "Vehicle exit recorded" : action === "approve" ? "Exit approved" : "Exit request saved"); } }
    catch (problem) { if (mounted.current) { setFormError(problem.message); reload(); } }
    finally { operation.current = false; if (mounted.current) setBusy(false); }
  }
  const print = (record) => { printButton.current = document.activeElement; setPrinting(record); };
  if (reportOpen) return <GateReportWorkspace key={storeId} storeId={storeId} store={store} notify={notify} onBack={() => { setReportOpen(false); reload(); }} />;
  return <section className="screen gate-pass-screen">
    <div className="gate-page-head"><div className="gate-page-title"><span className="gate-title-icon"><Truck size={24} /></span><div><small>INVENTORY / VEHICLE REGISTER</small><h2>Gate Pass</h2><p>Record vehicle arrivals, track vehicles inside and register departures.</p></div></div><div className="gate-actions"><button type="button" onClick={() => reload()} disabled={loading || busy}><RefreshCw size={16} /> Refresh</button>{permissions.view && <button type="button" onClick={() => { close(); setReportOpen(true); }} disabled={busy || loading}><FileBarChart size={17} /> Gate In/Out Report</button>}{permissions.entry && <button type="button" className="gate-primary" onClick={() => { setDraft(entryDraft()); setFormError(""); setMode("entry"); }} disabled={busy}><Plus size={17} /> New vehicle entry</button>}{permissions.exit && <button type="button" className="gate-primary" onClick={() => { setActiveId(""); setExitQuery(""); setFormError(""); setMode("select-exit"); window.scrollTo({ top: 0, behavior: "smooth" }); }} disabled={busy || loading}><LogOut size={17} /> Gate Out</button>}</div></div>
    {error && <div className="gate-error" role="alert">{error}<button type="button" onClick={() => reload()}>Retry</button></div>}
    {data && <div className="gate-metrics"><article><span><Truck size={20} /></span><div><small>Vehicles inside</small><strong>{data.summary.inside}</strong></div></article><article><span><LogIn size={20} /></span><div><small>Entries today</small><strong>{data.summary.entries_today}</strong></div></article><article><span><LogOut size={20} /></span><div><small>Exits today</small><strong>{data.summary.exits_today}</strong></div></article></div>}
    {mode === "select-exit" && <section className="gate-card gate-out-picker" aria-label="Select vehicle for gate out">
      <header className="gate-card-head"><div><h3>Gate Out</h3><p>Select a vehicle currently inside to record its departure.</p></div><button type="button" aria-label="Close gate out selection" onClick={close}><X size={18} /></button></header>
      <label className="gate-search"><Search size={17} /><input autoFocus aria-label="Search vehicle for gate out" value={exitQuery} onChange={(event) => setExitQuery(event.target.value)} placeholder="Search vehicle number, driver or company" onKeyDown={(event) => { if (event.key === "Enter" && exitVehicles.length === 1) { event.preventDefault(); openExit(exitVehicles[0]); } }} /></label>
      <div className="gate-out-vehicles">{exitVehicles.map((record) => <button key={record.id} type="button" className="gate-out-vehicle" aria-label={`Gate out ${record.vehicle_number}`} onClick={() => openExit(record)}><span><strong>{record.vehicle_number}</strong><small>{record.driver_name} · {record.vehicle_type}</small><small>Entered {time(record.entered_at)}</small></span><span className={`gate-status ${statusClass(record)}`}>{gateStatus(record)}</span><ArrowRight size={17} /></button>)}</div>
      {!exitVehicles.length && <div className="gate-empty"><Truck size={28} /><strong>{records.some((record) => record.status !== "EXITED") ? "No matching vehicles inside" : "No vehicles are inside"}</strong><span>{records.some((record) => record.status !== "EXITED") ? "Try another vehicle number, driver or company." : "A vehicle must have a gate-in entry before recording gate out."}</span></div>}
    </section>}
    {mode === "entry" && <form className="gate-card gate-entry-form" aria-label="New vehicle entry" onSubmit={save}>
      <header className="gate-card-head"><div><h3>New vehicle entry</h3><p>Entry time and gate pass number are recorded automatically.</p></div><button type="button" aria-label="Close vehicle entry" onClick={close} disabled={busy}><X size={18} /></button></header>
      <div className="gate-form-grid"><label><span>Vehicle number *</span><input autoFocus value={draft.vehicle_number} onChange={(event) => update("vehicle_number", event.target.value.toUpperCase())} placeholder="KL 01 AB 1234" maxLength={40} required /></label><label><span>Vehicle type *</span><select value={draft.vehicle_type} onChange={(event) => update("vehicle_type", event.target.value)}>{vehicleTypes.map((type) => <option key={type}>{type}</option>)}</select></label><label><span>Driver name *</span><input value={draft.driver_name} onChange={(event) => update("driver_name", event.target.value)} maxLength={160} placeholder="Driver's full name" required /></label><label><span>Driver phone</span><input type="tel" value={draft.driver_phone} onChange={(event) => update("driver_phone", event.target.value)} maxLength={30} placeholder="Contact number" /></label><label className="gate-span-2"><span>Supplier / company</span><input value={draft.supplier_name} onChange={(event) => update("supplier_name", event.target.value)} maxLength={180} placeholder="Business or visitor's company" /></label><label className="gate-span-2"><span>Entry purpose *</span><select value={draft.purpose} onChange={(event) => update("purpose", event.target.value)}>{entryPurposes.map((purpose) => <option key={purpose}>{purpose}</option>)}</select></label><label className="gate-span-all"><span>Remarks</span><textarea rows={2} value={draft.remarks} onChange={(event) => update("remarks", event.target.value)} placeholder="Optional entry notes" /></label></div>
      <details className="gate-extra"><summary>Goods and bill references <span>Optional</span></summary><div className="gate-form-grid"><label className="gate-span-2"><span>Material / goods</span><input value={draft.material} onChange={(event) => update("material", event.target.value)} /></label><label><span>Quantity</span><input type="number" min="0" step="0.001" value={draft.quantity} onChange={(event) => update("quantity", event.target.value)} /></label><label><span>Unit</span><select value={draft.unit} onChange={(event) => update("unit", event.target.value)}><option value="">Choose unit</option>{["PCS", "kg", "g", "litre", "box", "bag", "tonne"].map((unit) => <option key={unit}>{unit}</option>)}</select></label></div><div className="gate-bill-heading"><strong>Bill references</strong><button type="button" onClick={() => update("bills", [...draft.bills, { number: "", bill_date: "", amount: "" }])}><Plus size={14} /> Add bill</button></div>{draft.bills.map((bill, index) => <div className="gate-bill-row" key={index}>{[["number", "Bill number", "text"], ["bill_date", "Bill date", "date"], ["amount", "Bill amount", "number"]].map(([key, label, type]) => <label key={key}><span>{label}</span><input type={type} min={type === "number" ? "0" : undefined} step={type === "number" ? "0.01" : undefined} value={bill[key]} required={key === "number"} onChange={(event) => update("bills", draft.bills.map((entry, i) => i === index ? { ...entry, [key]: event.target.value } : entry))} /></label>)}<button type="button" aria-label={`Remove bill ${index + 1}`} onClick={() => update("bills", draft.bills.filter((_, i) => i !== index))}><X size={17} /></button></div>)}</details>
      {formError && <p className="gate-error" role="alert">{formError}</p>}<footer className="gate-form-footer"><span><Clock size={15} /> Current date and time will be saved.</span><div className="gate-actions"><button type="button" onClick={close} disabled={busy}>Cancel</button><button className="gate-primary" type="submit" disabled={busy || loading}><LogIn size={17} /> {busy ? "Saving…" : "Record entry"}</button></div></footer>
    </form>}
    {mode === "exit" && active && <form className="gate-card" aria-label="Vehicle exit" onSubmit={(event) => move("request-exit", event)}>
      <header className="gate-card-head"><div><h3>Vehicle exit · {active.vehicle_number}</h3><p>{active.driver_name} · Entered {time(active.entered_at)}</p></div><button type="button" aria-label="Close vehicle exit" onClick={close} disabled={busy}><X size={18} /></button></header>
      {!active.exit ? <><div className="gate-form-grid"><label className="gate-span-2"><span>Exit purpose *</span><select value={outDraft.purpose} onChange={(event) => updateOut("purpose", event.target.value)}>{exitPurposes.map((purpose) => <option key={purpose}>{purpose}</option>)}</select></label><label className="gate-span-2"><span>Bill / challan reference {restrictedExits.has(outDraft.purpose) && !wasteExits.has(outDraft.purpose) ? "*" : ""}</span><input value={outDraft.document_number} onChange={(event) => updateOut("document_number", event.target.value)} maxLength={120} required={["Goods Dispatch", "Stock Transfer", "Supplier Return"].includes(outDraft.purpose)} /></label>{restrictedExits.has(outDraft.purpose) && <><label className="gate-span-2"><span>Material / goods {wasteExits.has(outDraft.purpose) ? "*" : ""}</span><input value={outDraft.material} onChange={(event) => updateOut("material", event.target.value)} required={wasteExits.has(outDraft.purpose)} /></label><label><span>Quantity {wasteExits.has(outDraft.purpose) ? "*" : ""}</span><input type="number" min={wasteExits.has(outDraft.purpose) ? "0.001" : "0"} step="0.001" value={outDraft.quantity} onChange={(event) => updateOut("quantity", event.target.value)} required={wasteExits.has(outDraft.purpose)} /></label><label><span>Unit {wasteExits.has(outDraft.purpose) ? "*" : ""}</span><select value={outDraft.unit} onChange={(event) => updateOut("unit", event.target.value)} required={wasteExits.has(outDraft.purpose)}><option value="">Choose unit</option>{["PCS", "kg", "g", "litre", "box", "bag", "tonne"].map((unit) => <option key={unit}>{unit}</option>)}</select></label><label className="gate-span-2"><span>Destination {wasteExits.has(outDraft.purpose) ? "*" : ""}</span><input value={outDraft.destination} onChange={(event) => updateOut("destination", event.target.value)} maxLength={240} required={wasteExits.has(outDraft.purpose)} /></label></>}{wasteExits.has(outDraft.purpose) && <><label><span>Waste / damage type *</span><input value={outDraft.waste_type} onChange={(event) => updateOut("waste_type", event.target.value)} maxLength={80} required /></label><label><span>Amount {outDraft.purpose === "Scrap Sale" ? "*" : ""}</span><input type="number" min="0" step="0.01" value={outDraft.amount} onChange={(event) => updateOut("amount", event.target.value)} required={outDraft.purpose === "Scrap Sale"} /></label></>}<label className="gate-span-all"><span>Exit remarks</span><textarea rows={2} value={outDraft.remarks} onChange={(event) => updateOut("remarks", event.target.value)} /></label></div>{restrictedExits.has(outDraft.purpose) && <p className="gate-notice">This exit requires manager approval before the vehicle can leave.</p>}</> : <div className="gate-exit-summary"><span className={`gate-status ${statusClass(active)}`}>{gateStatus(active)}</span><strong>{active.exit.purpose}</strong><p>{active.exit.document_number || active.exit.destination || "Exit request recorded"}</p>{restrictedExits.has(active.exit.purpose) && !active.exit.approved_at && <p>Manager approval is required before confirming exit.</p>}</div>}
      {formError && <p className="gate-error" role="alert">{formError}</p>}<footer className="gate-form-footer"><button type="button" onClick={close} disabled={busy}><ArrowLeft size={15} /> Back to register</button><div className="gate-actions">{!active.exit ? <button className="gate-primary" type="submit" disabled={busy || loading}>Save exit request <ArrowRight size={16} /></button> : restrictedExits.has(active.exit.purpose) && !active.exit.approved_at ? permissions.approve && <button className="gate-primary" type="button" onClick={() => move("approve")} disabled={busy || loading}><Check size={16} /> Approve exit</button> : <button className="gate-primary" type="button" onClick={() => move("confirm")} disabled={busy || loading}><LogOut size={16} /> Confirm vehicle exit</button>}</div></footer>
    </form>}
    <section className="gate-card gate-register" aria-label="Vehicle register"><div className="gate-card-head"><div><h3>Vehicle register</h3><p>Latest entries first · Includes all vehicles still inside.</p></div><span className="gate-count">{shown.length} entries</span></div><div className="gate-toolbar"><label className="gate-search"><Search size={17} /><input aria-label="Search vehicles" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search vehicle, driver, company or bill number" /></label><div className="gate-filters" aria-label="Filter vehicle entries">{["All", "Inside", "Awaiting approval", "Exited"].map((value) => <button key={value} type="button" aria-pressed={filter === value} className={filter === value ? "selected" : ""} onClick={() => setFilter(value)}>{value}</button>)}</div></div>
      <div className="gate-table-wrap"><table className="gate-table"><thead><tr><th>Gate pass / entry time</th><th>Vehicle / driver</th><th>Company / purpose</th><th>Status</th><th>Exit time</th><th>Actions</th></tr></thead><tbody>{shown.map((record) => <tr key={record.id}><td><strong>{record.gate_in_number}</strong><small>{time(record.entered_at)}</small></td><td><button type="button" className="gate-vehicle-link" onClick={() => setDetailId(record.id)}>{record.vehicle_number}</button><small>{record.driver_name} · {record.vehicle_type}</small></td><td>{record.supplier_name || "—"}<small>{record.purpose}</small></td><td><span className={`gate-status ${statusClass(record)}`}>{gateStatus(record)}</span></td><td>{time(record.exit?.exited_at)}</td><td><div className="gate-actions"><button type="button" onClick={() => setDetailId(record.id)} aria-label={`View ${record.vehicle_number}`}>View</button><button type="button" onClick={() => print(record)} aria-label={`Print ${record.vehicle_number}`}><Printer size={15} /></button>{record.status !== "EXITED" && permissions.exit && <button type="button" onClick={() => openExit(record)}>Exit <LogOut size={14} /></button>}</div></td></tr>)}{!shown.length && <tr><td colSpan={6}><div className="gate-empty"><Truck size={28} /><strong>{loading ? "Loading vehicle entries…" : error ? "Vehicle register unavailable" : records.length ? "No matching vehicle entries" : "No vehicle entries yet"}</strong><span>{!loading && !error && (records.length ? "Try another search or filter." : "Record the first vehicle arrival using New vehicle entry.")}</span></div></td></tr>}</tbody></table></div>
    </section>
    {detail && <GateDialog record={detail} onClose={() => setDetailId("")} onPrint={print} />}
    {printing && <GatePassPrint record={printing} store={store} />}
  </section>;
}
