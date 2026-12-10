import React, { useEffect, useState } from "react";
import { useBusinessState } from "./use-business-state.js";
import { ReportsWorkspace } from "./reports-workspace.jsx";
import { GateReportWorkspace } from "./gate-report-workspace.jsx";
import { loadBranchTransfers } from "./production-api.js";
import { ledgerReportDatePreset } from "./ledger-report.js";
import { buildPurchasingReport, purchasingReportCatalog } from "./purchasing-reports.js";

export function PurchasingReportsWorkspace({ storeId, selectedReport, reports, onSelectReport, onBack, download, notify }) {
  const [transactions] = useBusinessState(`vestora-inventory-transactions-${storeId}`, []);
  const [payments] = useBusinessState(`vestora-finance-vendor-payments-${storeId}`, []);
  const [orders] = useBusinessState(`vestora-purchase-orders-${storeId}`, []);
  const [drafts] = useBusinessState(`vestora-purchase-drafts-${storeId}`, []);
  const [grns] = useBusinessState(`vestora-grn-register-${storeId}`, []);
  const [inventory] = useBusinessState(`vestora-inventory-${storeId}`, []);
  const [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [search, setSearch] = useState(""), [filter, setFilter] = useState("All");
  const [transferState, setTransferState] = useState({ rows: [], loading: false, error: "" });
  useEffect(() => { setFilter("All"); setSearch(""); }, [selectedReport]);
  useEffect(() => {
    if (selectedReport !== "Recent branch transfers") return;
    const controller = new AbortController();
    setTransferState({ rows: [], loading: true, error: "" });
    loadBranchTransfers(storeId, "", controller.signal)
      .then(data => { if (!controller.signal.aborted) setTransferState({ rows: data.history || [], loading: false, error: "" }); })
      .catch(error => { if (!controller.signal.aborted) setTransferState({ rows: [], loading: false, error: error.message }); });
    return () => controller.abort();
  }, [storeId, selectedReport]);
  if (selectedReport === "Gate in / out") return <GateReportWorkspace storeId={storeId} onBack={onBack} notify={notify} />;
  const validRange = !(from && to && from > to);
  const matches = value => validRange && (!from || value >= from) && (!to || value <= to);
  const report = buildPurchasingReport(selectedReport, { transactions, payments, orders, drafts, grns, inventory, transfers: transferState.rows }, matches);
  const options = [...new Set(report.rows.map(row => String(row[report.filter.column] ?? "—")))].sort();
  const rows = report.rows.filter(row => (filter === "All" || String(row[report.filter.column] ?? "—") === filter) && row.join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const money = value => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 }).format(value);
  const totals = { 0: "TOTAL", ...Object.fromEntries(report.money.map(index => [index, money(rows.reduce((sum, row) => sum + Number(row[index] || 0), 0))])) };
  const description = purchasingReportCatalog.find(([name]) => name === selectedReport)?.[1] || "Unpaid supplier balances from recorded purchases, returns and payments.";
  const balances = ["Purchase register", "Vendor-wise purchases", "Supplier outstanding"].includes(selectedReport);
  return <>
    {selectedReport === "Recent branch transfers" && (transferState.loading || transferState.error) && <p role="status">{transferState.loading ? "Loading branch transfers…" : `Could not load branch transfers: ${transferState.error}`}</p>}
    <ReportsWorkspace selectedReport={selectedReport} reports={reports} onSelectReport={onSelectReport}
      onBack={onBack} backLabel="Back to all reports" columnScope="purchasing" eyebrow="PURCHASE & INVENTORY REPORTS"
      description={`${description}${balances ? " Date filters select purchase invoices; paid and balance values include all recorded settlements to date." : ""}`}
      fixedPeriod={selectedReport === "Low stock & reorder" ? "Current stock snapshot" : undefined}
      fromDate={from} toDate={to} onFromDateChange={setFrom} onToDateChange={setTo} dateRangeValid={validRange}
      onDatePreset={preset => { const dates = preset === "All time" ? { from: "", to: "" } : ledgerReportDatePreset(preset); setFrom(dates.from); setTo(dates.to); }}
      search={search} onSearchChange={setSearch} filter={filter} onFilterChange={setFilter}
      filterLabel={report.filter.label} filterOptions={options} columns={report.columns} rows={rows} columnTotals={totals}
      formatCell={(value, index) => report.money.includes(index) ? money(value) : value}
      onAction={(action, exported) => {
        if (["CSV", "Excel"].includes(action)) download(action, exported, selectedReport.toLowerCase().replaceAll(" ", "-"));
        else window.print();
      }} />
  </>;
}
