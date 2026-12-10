export const sectionRows = section => section.exportRows || section.rows || [];
export const incompleteSnapshot = snapshot => snapshot.sections.some(section => sectionRows(section).length < section.totalRows);
export function spreadsheetColumn(index) {
  let name = "";
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}
// Only displayed currency is converted to numbers. Keep phone numbers, SKUs,
// account codes and arbitrary user text as text, including leading zeroes.
const exportCell = value => typeof value === "string" && /^-?₹\d[\d,]*(?:\.\d+)?$/.test(value)
  ? Number(value.replace(/[₹,]/g, "")) : value;
export function vestyExportTable(snapshot, branch = "") {
  const rows = [["Branch", branch], ["Captured at", snapshot.asOf || ""], []];
  for (const section of snapshot.sections) {
    const records = sectionRows(section);
    rows.push([section.section || section.name || snapshot.name], ["Period", section.period || "Current report"],
      ["Rows included", records.length, "Report rows", section.totalRows],
      ...(records.length < section.totalRows ? [["Partial report: loaded rows only. Open the full report to export all records."]] : []),
      section.columns, ...records.map(row => row.map(exportCell)));
    if (Object.keys(section.totals || {}).length) rows.push(section.columns.map((_, index) => exportCell(section.totals[index] ?? "")));
    rows.push([]);
  }
  return { columns: [snapshot.name || "Vesty report"], rows };
}
