import { unitLabel } from "./unit-display.js";
import { tableWorkbook } from "./xlsx-workbook.js";

export const STOCK_COUNT_COLUMNS = ["SKU", "Product", "Stock row", "Current stock", "Unit", "New stock quantity"];

export function stockCountWorkbook(rows = []) {
  return tableWorkbook(STOCK_COUNT_COLUMNS, rows.map((row) => {
    const factor = Number(row.count_factor || 1);
    const current = row.count_basis === "sealed" ? Number(row.sealed_packages || 0) : Number(row.quantity || 0) / factor;
    return [row.sku || "", row.name || "", String(row.balance || ""), Number.isFinite(current) ? current : "", unitLabel(row.count_unit || ""), ""];
  }), "Stock count");
}

export function reviewStockCountWorkbook(sheetRows = [], stockRows = []) {
  const headings = (sheetRows[0]?.cells || []).map((cell) => String(cell || "").trim().toLowerCase());
  const skuColumn = headings.indexOf("sku");
  const stockRowColumn = headings.indexOf("stock row");
  const quantityColumn = ["new stock quantity", "stock quantity", "opening stock"].map((name) => headings.indexOf(name)).find((index) => index >= 0);
  if (skuColumn < 0 || quantityColumn === undefined) throw new Error("The first row needs SKU and New stock quantity columns. Download the stock Excel template.");

  const quantities = {};
  const errors = [];
  let filled = 0;
  for (const sheetRow of sheetRows.slice(1)) {
    const rawQuantity = String(sheetRow.cells[quantityColumn] ?? "").trim();
    if (!rawQuantity) continue;
    filled++;
    const rowNumber = sheetRow.number || filled + 1;
    const sku = String(sheetRow.cells[skuColumn] ?? "").trim();
    const stockRowId = stockRowColumn >= 0 ? String(sheetRow.cells[stockRowColumn] ?? "").trim() : "";
    const matches = stockRows.filter((row) => String(row.sku || "").trim() === sku);
    const target = stockRowId ? matches.find((row) => String(row.balance) === stockRowId) : matches.length === 1 ? matches[0] : null;
    if (!sku || !matches.length) { errors.push(`Row ${rowNumber}: SKU ${sku || "is missing"} is not in this stock count.`); continue; }
    if (!target) { errors.push(`Row ${rowNumber}: choose a valid Stock row for ${sku}; this SKU has ${matches.length} stock rows.`); continue; }
    if (target.needs_link || target.needs_conversion || target.configuration_error || target.read_only_reason) {
      errors.push(`Row ${rowNumber}: ${target.name || sku} cannot be edited until its stock unit or ledger link is corrected.`); continue;
    }
    if (!/^\d+(?:\.\d{1,6})?$/.test(rawQuantity) || !Number.isFinite(Number(rawQuantity)) || Number(rawQuantity) > 1e12 || target.count_basis === "sealed" && !/^\d+$/.test(rawQuantity)) {
      errors.push(`Row ${rowNumber}: enter a valid ${target.count_basis === "sealed" ? "whole pack" : "nonnegative"} quantity for ${sku}.`); continue;
    }
    if (Object.hasOwn(quantities, target.balance)) { errors.push(`Row ${rowNumber}: ${sku} / ${target.balance} appears more than once.`); continue; }
    quantities[target.balance] = rawQuantity;
  }
  if (!filled) errors.push("Enter at least one New stock quantity. Blank rows are left unchanged; use 0 to set stock to zero.");
  return { quantities, errors, filled };
}
