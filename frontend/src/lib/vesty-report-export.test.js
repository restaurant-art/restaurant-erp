import test from "node:test";
import assert from "node:assert/strict";
import { incompleteSnapshot, spreadsheetColumn, vestyExportTable } from "./vesty-report-export.js";
import { tableWorkbook } from "./xlsx-workbook.js";

test("Vesty Excel includes rows beyond the chat preview, dates, sections and totals", async () => {
  const records = Array.from({ length: 56 }, (_, i) => [`INV-${i}`, "₹1,250.50", "00123"]);
  const snapshot = { name: "Credit report", asOf: "2026-12-10T10:00:00Z", sections: [
    { name: "Credit report", period: "2026-12-01 to 2026-12-10", columns: ["Bill", "Credit", "Code"], rows: records.slice(0, 30), exportRows: records, totalRows: 56, totals: { 0: "TOTAL", 1: "₹70,028.00" } },
    { name: "Credit report", section: "Settlements", period: "Today", columns: ["Customer", "Amount"], rows: [["=HYPERLINK(bad)", "-₹20.00"]], totalRows: 1, totals: {} },
  ] };
  const table = vestyExportTable(snapshot, "Test / Branch");
  assert.equal(incompleteSnapshot(snapshot), false);
  assert.ok(table.rows.some(row => row[0] === "INV-55"));
  assert.ok(table.rows.some(row => row[0] === "Period" && row[1] === "2026-12-01 to 2026-12-10"));
  assert.ok(table.rows.some(row => row[0] === "Settlements"));
  assert.deepEqual(table.rows.find(row => row[0] === "INV-0"), ["INV-0", 1250.5, "00123"]);
  assert.deepEqual(table.rows.find(row => row[0] === "TOTAL"), ["TOTAL", 70028, ""]);
  const content = new TextDecoder().decode(await tableWorkbook(table.columns, table.rows).arrayBuffer());
  assert.match(content, /INV-55/);
  assert.match(content, /<v>1250.5<\/v>/);
  assert.match(content, /00123/);
  assert.match(content, /=HYPERLINK/);
  assert.doesNotMatch(content, /<f>/);
});

test("partial loaded-page reports are explicitly labelled and keep zero totals", () => {
  const snapshot = { name: "Gate", sections: [{ columns: ["Visit", "Value"], rows: [["01", "₹0.00"]], totalRows: 80, totals: { 0: "TOTAL", 1: 0 } }] };
  assert.equal(incompleteSnapshot(snapshot), true);
  const table = vestyExportTable(snapshot);
  assert.ok(table.rows.some(row => String(row[0]).startsWith("Partial report:")));
  assert.deepEqual(table.rows.find(row => row[0] === "TOTAL"), ["TOTAL", 0]);
  assert.equal(spreadsheetColumn(0), "A");
  assert.equal(spreadsheetColumn(25), "Z");
  assert.equal(spreadsheetColumn(26), "AA");
});
