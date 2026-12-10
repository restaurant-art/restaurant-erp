import React, { useEffect, useMemo, useState } from "react";
import { ReportsWorkspace } from "./reports-workspace.jsx";
import { buildFinanceReport, financeReportGroups, financeReportNames, postedSaleReference, saleDate, summarizeFinanceReport } from "./finance-reports.js";
import { defaultLedgerReportDates, ledgerReportDatePreset } from "./ledger-report.js";
import { LedgerReportWorkspace } from "./ledger-report-workspace.jsx";
import { downloadReportTable } from "./report-columns.js";
import { loadPostedSaleCosts } from "./production-api.js";
import "./finance-reports-hub.css";

const safeFileName = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const reportDescription = (name) => financeReportGroups.flatMap((group) => group.reports).find(([reportName]) => reportName === name)?.[1] || "Live financial records and totals for your selected period.";

export function FinanceReportsHub({ data, storeId, notify, reportRequest = null, onBackToReports }) {
  const initialDates = useMemo(() => defaultLedgerReportDates(), []);
  const [selectedReport, setSelectedReport] = useState(reportRequest?.report || "");
  const [fromDate, setFromDate] = useState(initialDates.from);
  const [toDate, setToDate] = useState(initialDates.to);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All");
  const [postedCosts, setPostedCosts] = useState(null);
  const costsRequired = storeId && ["Profit & Loss", "Balance Sheet"].includes(selectedReport);
  const costReferences = JSON.stringify(costsRequired ? [...new Set((data.salesLedger || [])
    .filter((bill) => !saleDate(bill) || ((!toDate || saleDate(bill) <= toDate) &&
      (selectedReport === "Balance Sheet" || !fromDate || saleDate(bill) >= fromDate)))
    .map(postedSaleReference).filter(Boolean))] : []);
  const costKey = JSON.stringify([storeId, costReferences]);
  useEffect(() => {
    if (!costsRequired) return;
    let active = true;
    let revision = 0;
    const refresh = async (event) => {
      if (event?.detail && String(event.detail.storeId) !== String(storeId)) return;
      const current = ++revision;
      const references = JSON.parse(costReferences);
      try {
        const batches = [];
        for (let index = 0; index < references.length; index += 500) {
          batches.push(await loadPostedSaleCosts(storeId, references.slice(index, index + 500)));
          if (!active || current !== revision) return;
        }
        if (active) setPostedCosts({
          key: costKey, enabled: batches.some((batch) => batch.enabled),
          costs: Object.assign({}, ...batches.map((batch) => batch.costs)),
        });
      } catch {
        if (active && current === revision) setPostedCosts(null);
      }
    };
    refresh();
    window.addEventListener("uvpro-kitchen-updated", refresh);
    return () => { active = false; window.removeEventListener("uvpro-kitchen-updated", refresh); };
  }, [costKey, costReferences, costsRequired, storeId]);
  useEffect(() => {
    if (!reportRequest?.report) return;
    const dates = defaultLedgerReportDates();
    setSelectedReport(reportRequest.report);
    setFromDate(reportRequest.period?.from ?? dates.from);
    setToDate(reportRequest.period?.to ?? dates.to);
    setSearch("");
    setFilter("All");
  }, [reportRequest]);
  useEffect(() => {
    if (!selectedReport && !reportRequest?.report) onBackToReports?.();
  }, [selectedReport, reportRequest, onBackToReports]);
  const backToReports = () => onBackToReports ? onBackToReports() : setSelectedReport("");
  const datesAreValid = !fromDate || !toDate || fromDate <= toDate;
  const costState = postedCosts?.key === costKey ? postedCosts : null;
  const report = useMemo(() => selectedReport ? buildFinanceReport(selectedReport, {
    ...data, requirePostedCosts: Boolean(costsRequired && costState?.enabled !== false), postedSaleCosts: costState?.costs,
  }, { from: fromDate, to: toDate }) : null, [selectedReport, data, fromDate, toDate, costsRequired, costState]);
  const filteredRecords = useMemo(() => {
    if (!report || !datesAreValid) return [];
    const needle = search.trim().toLowerCase();
    return report.records.filter((record) => {
      if (filter !== "All" && record.filter !== filter) return false;
      return !needle || record.cells.some((cell) => String(cell ?? "").toLowerCase().includes(needle));
    });
  }, [report, datesAreValid, filter, search]);

  const selectReport = (name) => {
    const dates = defaultLedgerReportDates();
    setSelectedReport(name);
    setFromDate(dates.from);
    setToDate(dates.to);
    setSearch("");
    setFilter("All");
  };
  const selectDatePreset = (preset) => {
    if (preset === "All time") {
      setFromDate("");
      setToDate("");
      return;
    }
    const dates = ledgerReportDatePreset(preset);
    setFromDate(dates.from);
    setToDate(dates.to);
  };
  const exportReport = (type, table) => {
    if (["PDF", "Print"].includes(type)) {
      window.print();
      return;
    }
    downloadReportTable(type, table, safeFileName(selectedReport));
    notify?.(`${selectedReport} ${type} export downloaded`);
  };

  if (selectedReport === "Ledger Report") return <LedgerReportWorkspace data={data} notify={notify} onBack={backToReports} />;

  if (selectedReport && report) return <div className="finance-report-detail">
    <ReportsWorkspace
      selectedReport={selectedReport}
      columnScope="finance"
      reports={financeReportNames}
      onSelectReport={selectReport}
      onBack={backToReports}
      eyebrow="FINANCE & TAX"
      description={reportDescription(selectedReport)}
      autoUpdate
      fromDate={fromDate}
      toDate={toDate}
      onFromDateChange={setFromDate}
      onToDateChange={setToDate}
      onDatePreset={selectDatePreset}
      dateRangeValid={datesAreValid}
      search={search}
      onSearchChange={setSearch}
      filter={filter}
      onFilterChange={setFilter}
      filterLabel={report.filterLabel}
      filterOptions={report.filterOptions}
      columns={report.columns}
      rows={filteredRecords.map((record) => record.cells)}
      columnTotals={summarizeFinanceReport(report, filteredRecords)}
      onAction={exportReport}
    />
  </div>;

  return null;
}
