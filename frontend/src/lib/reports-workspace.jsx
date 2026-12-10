import React, { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpDown, CalendarDays, ChevronLeft, ChevronRight, FileBarChart, FileDown, FileSearch, FileSpreadsheet, ListFilter, Printer, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import "./reports-workspace.css";
import { SalesBillDialog } from "./sales-bill-dialog.jsx";
import { ReportColumnControls, useReportColumns } from "./report-columns.jsx";
import { projectReportTable } from "./report-columns.js";
import { useVestyReportSnapshot } from "./vesty-report-snapshot.js";

const descriptions = {
  "Daily sales": "Review bills, payments, discounts, and sales for your selected period.",
  "Item-wise sales": "See what sold, quantities billed, and the sales value of each item.",
  "Category-wise sales": "Compare sales, GST, discounts and refunds by category. A bill can count in more than one category. Bill-level adjustments are shared across the original items.",
  GST: "Review taxable values and GST totals for the selected period.",
  "Inventory valuation": "Review stock quantities, unit costs, and inventory value.",
  "Open counter shifts": "Active shifts and timed-out shifts still waiting for a cash count. Date filters apply to the opening date.",
  "Cashier closing": "Review shift closing balances and cash variances.",
  "Void and refund": "Review cancelled items, refunds, and their recorded reasons.",
};
const isNumericColumn = (column) => /^(qty|quantity|bills|items sold|item lines|stock$|unit cost|stock value|rate$|sales$|gst\b|discounts?\b|refunds\b|subtotal$|total$|amount$|outstanding$|invoices$|opening\b|cash sales|expected$|closed amount|taxable\b|gross sales|net sales|food cost|gross profit|margin$|recipe cost|total food cost|service sales|bills handled)/i.test(column);
const numericValue = (value) => {
  if (typeof value === "number") return value;
  const text = String(value ?? "").trim();
  return /^[-+₹\d.,%\s]+$/.test(text) && /\d/.test(text) ? Number(text.replace(/[^\d.+-]/g, "")) : null;
};

export function ReportsWorkspace({ rowAction, selectedReport, reports, onSelectReport, range, onRangeChange, reportDate, onDateChange, fixedPeriod,
  fromDate = "", toDate = "", onVestyPeriodChange, onFromDateChange, onToDateChange, onDatePreset, dateRangeValid = true,
  search, onSearchChange, filter, onFilterChange, filterLabel, filterOptions, columns, rows, columnTotals, onAction,
  category = "", onCategoryChange, categoryOptions, columnScope = "sales", defaultHiddenColumns, formatCell = (value) => value,
  onBack, backLabel = "Back to finance reports", sourceAction, summaryColumns, eyebrow = "BUSINESS REPORTS", description = "", autoUpdate = false, bills = [], refunds = [] }) {
  const [selectedBill, setSelectedBill] = useState(null);
  useVestyReportSnapshot({ name: selectedReport, columns, rows: rows.map(row => row.map(formatCell)), totals: columnTotals,
    period: fixedPeriod || (onFromDateChange ? `${fromDate || "All dates"} to ${toDate || "Present"}` : reportDate || range || "Current report"),
    applyRequest: request => {
      let changed = false;
      if (request.period && onVestyPeriodChange && (!onFromDateChange || fromDate !== request.period.from || toDate !== request.period.to)) { onVestyPeriodChange(request.period); return true; }
      if (request.period && onFromDateChange && onToDateChange) {
        if (fromDate !== request.period.from) { onFromDateChange(request.period.from); changed = true; }
        if (toDate !== request.period.to) { onToDateChange(request.period.to); changed = true; }
      }
      if (search) { onSearchChange?.(""); changed = true; }
      if (filter && filter !== "All") { onFilterChange?.("All"); changed = true; }
      return changed;
    } });
  const billsById = new Map(bills.map((bill) => [bill.id, bill]));
  useEffect(() => { setSelectedBill(null); }, [selectedReport]);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [sort, setSort] = useState(null);
  const [printing, setPrinting] = useState(false);
  const columnSelection = useReportColumns(`${columnScope}:${selectedReport}`, columns, defaultHiddenColumns);
  const visibleColumns = columnSelection.indices;
  useEffect(() => {
    const beforePrint = () => flushSync(() => setPrinting(true));
    const afterPrint = () => setPrinting(false);
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", afterPrint);
    return () => { window.removeEventListener("beforeprint", beforePrint); window.removeEventListener("afterprint", afterPrint); };
  }, []);
  useEffect(() => { setPage(0); }, [selectedReport, range, reportDate, fromDate, toDate, search, filter, category, pageSize, sort]);
  useEffect(() => { setSort(null); }, [selectedReport]);
  const usesDateRange = typeof onFromDateChange === "function" && typeof onToDateChange === "function";
  const displayDate = (value) => value ? new Date(`${value}T12:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
  const period = fixedPeriod || (usesDateRange
    ? fromDate && toDate ? `${displayDate(fromDate)} to ${displayDate(toDate)}` : fromDate ? `From ${displayDate(fromDate)}` : toDate ? `Up to ${displayDate(toDate)}` : "All dates"
    : reportDate ? displayDate(reportDate) : range === "All" ? "All dates" : range === "7 days" ? "Last 7 days" : range === "Month" ? "This month" : range);
  const hasFilters = Boolean(search.trim() || filter !== "All" || category || (!usesDateRange && reportDate));
  const resetFilters = () => { onSearchChange(""); onFilterChange?.("All"); onCategoryChange?.(""); if (!usesDateRange) onDateChange?.(""); };
  const orderedRows = sort && visibleColumns.includes(sort.column) ? [...rows].sort((first, second) => {
    const a = first[sort.column];
    const b = second[sort.column];
    const numberA = numericValue(a);
    const numberB = numericValue(b);
    const comparison = isNumericColumn(columns[sort.column]) && numberA !== null && numberB !== null
      ? numberA - numberB : String(a ?? "").localeCompare(String(b ?? ""), "en-IN", { numeric: true, sensitivity: "base" });
    return sort.direction === "asc" ? comparison : -comparison;
  }) : rows;
  const pages = Math.max(1, Math.ceil(orderedRows.length / pageSize));
  const activePage = Math.min(page, pages - 1);
  const start = activePage * pageSize;
  const pageRows = printing ? orderedRows : orderedRows.slice(start, start + pageSize);
  const summaryIndices = summaryColumns ? summaryColumns.map((label) => columns.indexOf(label))
    : Object.keys(columnTotals).map(Number).filter((index) => columnTotals[index] !== "TOTAL" && visibleColumns.includes(index)).slice(-3).reverse();
  const summaries = summaryIndices.filter((index) => columnTotals[index] != null).map((index) => ({ label: columns[index], value: columnTotals[index] }));
  summaries.push({ label: "Records", value: rows.length.toLocaleString("en-IN") });
  const runAction = (action) => onAction(action, ["CSV", "Excel"].includes(action)
    ? projectReportTable(columns, orderedRows, visibleColumns) : undefined);
  const totalLabelHidden = !visibleColumns.some((index) => columnTotals[index] === "TOTAL");
  const hasVisibleTotal = visibleColumns.some((index) => columnTotals[index] != null);

  return <section className="screen reports-workspace" aria-label="Reports workspace">
    <div className="reports-print-surface print-report">
      <header className="reports-page-head">
        <div className="reports-title-group">{onBack && <button type="button" className="reports-back-button" aria-label={backLabel} title={backLabel} onClick={onBack}><ArrowLeft size={20} /></button>}<div className="reports-title-icon"><FileBarChart size={24} /></div><div>
          <span className="reports-eyebrow">{eyebrow}</span><h2>{selectedReport}</h2>
          <p>{description || descriptions[selectedReport] || "Explore detailed records and totals for your selected report."}</p>
        </div></div>
        <div className="reports-export-actions" aria-label="Export report">
          {sourceAction}
          {autoUpdate && <span className="reports-auto-update"><RefreshCw size={15} />Updates automatically</span>}
          <button type="button" onClick={() => runAction("Excel")}><FileSpreadsheet size={16} />Excel</button>
          <button type="button" onClick={() => runAction("CSV")}><FileDown size={16} />CSV</button>
          <button type="button" onClick={() => runAction("PDF")}><FileDown size={16} />PDF</button>
          <button type="button" className="reports-print-button" onClick={() => runAction("Print")}><Printer size={16} />Print</button>
        </div>
      </header>

      <section className="reports-filter-card" aria-label="Report filters">
        {!fixedPeriod && <div className="reports-primary-filters">
          <label className="reports-report-picker"><span>Report type</span><select value={selectedReport} onChange={(event) => onSelectReport(event.target.value)}>{reports.map((name) => <option key={name}>{name}</option>)}</select></label>
          {usesDateRange ? <>
            <label className="reports-date-picker"><span>From date</span><div><CalendarDays size={16} /><input aria-label="From date" type="date" value={fromDate} onChange={(event) => onFromDateChange(event.target.value)} /></div></label>
            <label className="reports-date-picker"><span>To date</span><div><CalendarDays size={16} /><input aria-label="To date" type="date" value={toDate} onChange={(event) => onToDateChange(event.target.value)} /></div></label>
          </> : <>
            <div className="reports-period-picker"><span>Report period</span><div className="reports-period-options" role="group" aria-label="Report period">{["Today", "7 days", "Month", "All"].map((option) => <button type="button" key={option} aria-pressed={!reportDate && range === option} onClick={() => { onDateChange(""); onRangeChange(option); }}>{option === "All" ? "All dates" : option === "Month" ? "This month" : option === "7 days" ? "Last 7 days" : option}</button>)}</div></div>
            <label className="reports-date-picker"><span>Specific date</span><div><CalendarDays size={16} /><input aria-label="Specific date" type="date" value={reportDate} onChange={(event) => onDateChange(event.target.value)} />{reportDate && <button type="button" aria-label="Clear date" onClick={() => onDateChange("")}><X size={14} /></button>}</div></label>
          </>}
        </div>}
        {usesDateRange && <div className="reports-range-presets" role="group" aria-label="Quick date range">{["Today", "This month", "Previous month", "Financial year to date", "All time"].map((preset) => <button type="button" key={preset} onClick={() => onDatePreset(preset)}>{preset}</button>)}</div>}
        {usesDateRange && !dateRangeValid && <div className="reports-date-error" role="alert">The From date must be before or the same as the To date.</div>}
        <div className={`reports-secondary-filters${categoryOptions ? " with-category" : ""}`}>
          <label className="reports-search"><Search size={18} /><input aria-label="Search report" placeholder="Search within this report…" value={search} onChange={(event) => onSearchChange(event.target.value)} />{search && <button type="button" aria-label="Clear report search" onClick={() => onSearchChange("")}><X size={15} /></button>}</label>
          {filterLabel && <label className="reports-value-filter"><ListFilter size={16} /><span>{filterLabel}</span><select aria-label={filterLabel} value={filter} onChange={(event) => onFilterChange(event.target.value)}><option value="All">{filterLabel === "Category" ? "All categories" : "All"}</option>{filterOptions.filter((option) => option !== "All").map((option) => <option key={option}>{option}</option>)}</select></label>}
          {categoryOptions && <label className="reports-value-filter"><ListFilter size={16} /><span>Category</span><select aria-label="Category" value={category} onChange={(event) => onCategoryChange(event.target.value)}><option value="">All categories</option>{categoryOptions.map((option) => <option key={option}>{option}</option>)}</select></label>}
          <button type="button" className="reports-reset" disabled={!hasFilters} onClick={resetFilters}><SlidersHorizontal size={15} />Reset filters</button>
        </div>
      </section>

      <section className="reports-summary-grid" aria-label="Report summary">{summaries.map((summary, index) => <article key={summary.label} className={index === 0 ? "reports-summary featured" : "reports-summary"}>
        <span>{summary.label}</span><strong>{summary.value}</strong><small>{index === summaries.length - 1 ? "Matching your selection" : "Total for filtered records"}</small>
      </article>)}</section>

      <section className="reports-data-card" aria-label="Report results">
        <div className="reports-table-heading"><div><h3>Report details</h3><span className="reports-record-count" role="status">{rows.length} {rows.length === 1 ? "record" : "records"}</span></div><span className="reports-period-caption"><CalendarDays size={14} />{period}</span></div>
        <ReportColumnControls key={selectedReport} label={selectedReport} columns={columns} selection={columnSelection} />
        <div className="reports-table-scroll" tabIndex={0} role="region" aria-label={`${selectedReport} table`}>
          <table className="reports-data-table"><caption>{selectedReport} · {period}</caption><thead><tr><th scope="col" className="reports-row-index">#</th>{visibleColumns.map((index) => { const column = columns[index]; return <th key={index} scope="col" className={isNumericColumn(column) ? "numeric" : ""} aria-sort={sort?.column === index ? sort.direction === "asc" ? "ascending" : "descending" : "none"}>
            <button type="button" onClick={() => setSort({ column: index, direction: sort?.column === index && sort.direction === "asc" ? "desc" : "asc" })}>{column}{sort?.column === index ? sort.direction === "asc" ? <ArrowUp size={13} /> : <ArrowDown size={13} /> : <ArrowUpDown size={12} />}</button>
          </th>; })}{rowAction && !printing && <th>Action</th>}</tr></thead>
          <tbody>{pageRows.map((row, rowIndex) => <tr key={`${rowIndex}-${row.join("-")}`}><td className="reports-row-index">{(printing ? 0 : start) + rowIndex + 1}</td>{visibleColumns.map((index) => <td key={index} className={isNumericColumn(columns[index]) ? "numeric" : ""}>{!printing && columns[index] === "Bill" && billsById.has(row[index]) ? <button type="button" className="reports-bill-link" aria-label={`View bill ${row[index]}`} onClick={() => setSelectedBill(billsById.get(row[index]))}>{row[index]}</button> : formatCell(row[index], index) ?? "—"}</td>)}{rowAction && !printing && <td>{rowAction(row)}</td>}</tr>)}
            {!rows.length && <tr><td colSpan={visibleColumns.length + 1}><div className="reports-empty"><span><FileSearch size={28} /></span><h3>{dateRangeValid ? "No records to display" : "Check the date range"}</h3><p>{!dateRangeValid ? "The From date must be before or the same as the To date." : hasFilters ? "Try a different search or clear your filters to see more records." : fixedPeriod ? "No branch records currently match this report." : "There are no records for this period. Try a wider date range."}</p>{(!fixedPeriod || hasFilters) && <button type="button" onClick={() => { if (!dateRangeValid && usesDateRange) onDatePreset("This month"); else { resetFilters(); if (!hasFilters) usesDateRange ? onDatePreset("All time") : onRangeChange("All"); } }}>{!dateRangeValid ? "Use this month" : hasFilters ? "Clear filters" : "View all dates"}</button>}</div></td></tr>}
          </tbody>
          {rows.length > 0 && hasVisibleTotal && <tfoot><tr><td className={totalLabelHidden ? "" : "reports-row-index"}>{totalLabelHidden ? "Total" : ""}</td>{visibleColumns.map((index) => <td key={index} className={isNumericColumn(columns[index]) ? "numeric" : ""}>{columnTotals[index] === "TOTAL" ? "Total" : columnTotals[index] ?? ""}</td>)}</tr></tfoot>}
          </table>
        </div>
        <footer className="reports-table-footer"><span>{rows.length ? `Showing ${start + 1}–${Math.min(start + pageSize, rows.length)} of ${rows.length} records` : "0 records"}</span><div className="reports-pagination"><label>Rows per page<select aria-label="Rows per page" value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>{[25, 50, 100].map((value) => <option key={value}>{value}</option>)}</select></label><span>{activePage + 1} / {pages}</span><button type="button" aria-label="Previous page" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}><ChevronLeft size={16} /></button><button type="button" aria-label="Next page" disabled={activePage + 1 >= pages} onClick={() => setPage(activePage + 1)}><ChevronRight size={16} /></button></div></footer>
      </section>
      <p className="reports-export-note">Exports include your selected columns and all filtered records.</p>
    </div>
    {selectedBill && <SalesBillDialog bill={selectedBill} refunds={refunds} onClose={() => setSelectedBill(null)} />}
  </section>;
}
