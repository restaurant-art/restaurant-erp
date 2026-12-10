import test from "node:test";
import assert from "node:assert/strict";
import { GATE_REPORT_COLUMNS, gateReportDuration, gateReportRows, gateReportTime } from "./gate-report.js";
import { tableWorkbook } from "./xlsx-workbook.js";

test("gate report uses the business timezone and preserves overnight durations", () => {
  assert.match(gateReportTime("2026-12-06T18:30:00Z", "Asia/Kolkata"), /7 Dec 2026.*00:00/);
  assert.equal(gateReportTime(null), "—");
  assert.equal(gateReportDuration(0), "0m");
  assert.equal(gateReportDuration(9000), "2h 30m");
  assert.equal(gateReportDuration(185700), "2d 3h 35m");
  assert.equal(gateReportDuration(null), "—");
});

test("gate Excel contains complete visit details, numeric amounts and safe text", async () => {
  const rows = gateReportRows([{ vehicle_number: 'KL01AB1234', driver_phone: '0987654321', driver_name: '=Test', status: 'EXITED',
    entered_at: '2026-12-07T00:00:00Z', gate_in_number: 'GIN-42', unit: 'piece', quantity: '2.500', bills: [{number: 'INV-1'}, {number: 'INV-2'}],
    duration_seconds: 9000, exit: { gate_out_number: 'GOUT-42', exited_at: '2026-12-07T02:30:00Z', document_number: 'OUT-1',
      amount: '0.00', quantity: '1', unit: 'pcs', exited_by_name: 'Security', destination: 'Warehouse' } }], 'Asia/Kolkata');
  const value = (column) => rows[0][GATE_REPORT_COLUMNS.indexOf(column)];
  assert.equal(rows[0].length, GATE_REPORT_COLUMNS.length);
  assert.equal(value('Driver phone'), '0987654321');
  assert.equal(value('Entry quantity'), 2.5);
  assert.equal(value('Entry unit'), 'PCS');
  assert.equal(value('Amount'), 0);
  assert.equal(value('Bill references'), 'INV-1; INV-2');
  assert.equal(value('Exit recorded by'), 'Security');
  assert.equal(value('Time on premises'), '2h 30m');
  const workbook = tableWorkbook(GATE_REPORT_COLUMNS, rows, 'Gate In Out');
  const xml = new TextDecoder().decode(await workbook.arrayBuffer());
  assert.match(xml, /GOUT-42/); assert.match(xml, /OUT-1/); assert.match(xml, /Warehouse/);
  assert.match(xml, /0987654321/); assert.doesNotMatch(xml, /<f>/);
});
