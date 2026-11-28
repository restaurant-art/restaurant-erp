import { downloadXlsx } from "./xlsx-workbook.js";

export function visibleColumnIndices(columns, hidden) {
  const hiddenNames = new Set(Array.isArray(hidden) ? hidden : []);
  const indices = columns.map((_, index) => index);
  const visible = indices.filter((index) => !hiddenNames.has(columns[index]));
  return visible.length ? visible : indices;
}

export function projectReportTable(columns, rows, indices) {
  return {
    columns: indices.map((index) => columns[index]),
    rows: rows.map((row) => indices.map((index) => row[index])),
  };
}

export function spreadsheetText(value) {
  const cell = String(value ?? "");
  return /^[\s]*[=+@-]/.test(cell) && !/^-?\d+(\.\d+)?$/.test(cell) ? `'${cell}` : cell;
}

export const quoteReportCsv = (value) => `"${spreadsheetText(value).replaceAll('"', '""')}"`;

export function downloadReportTable(format, table, fileName) {
  if (format === "Excel") {
    downloadXlsx(fileName, table.columns, table.rows);
    return;
  }
  const content = [table.columns, ...table.rows].map((row) => row.map(quoteReportCsv).join(",")).join("\r\n");
  const blob = new Blob(["\ufeff", content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName + ".csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
