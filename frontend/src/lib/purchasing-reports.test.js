import test from "node:test";
import assert from "node:assert/strict";
import { buildPurchasingReport as build, purchasingReportNames } from "./purchasing-reports.js";

const purchase = { id: "line1", type: "Purchase", purchaseId: "P1", date: "2026-12-01", supplier: "Vendor", invoice: "INV1", item: "Rice", quantity: 10, unit: "pcs", unitCost: 100, tax: 50, total: 1050, invoiceSummary: { total: 1100 } };
const returned = { id: "return1", type: "Purchase Return", purchaseId: "P1", returnId: "R1", date: "2026-12-08", supplier: "Vendor", invoice: "INV1", item: "Rice", quantity: 2, unit: "pcs", tax: 10, total: 210 };
test("every new table has a real empty state without example data", () => {
  for (const name of [...purchasingReportNames.filter(n => n !== "Gate in / out"), "Supplier outstanding"]) {
    const result = build(name);
    assert.ok(result.columns.length > 0, name);
    assert.deepEqual(result.rows, [], name);
  }
});
test("purchase register uses invoice total once and accounts for payments and returns", () => {
  const result = build("Purchase register", { transactions: [purchase, returned], payments: [{ purchaseId: "P1", amount: 300, date: "2026-12-09" }] });
  assert.deepEqual(result.rows[0].slice(5), [1100, 210, 300, 590, "Partially paid"]);
  assert.deepEqual(build("Supplier outstanding", { transactions: [purchase, returned] }).rows, [["Vendor", 1, 890]]);
});
test("return period uses return date and groups multiple item lines into one document", () => {
  const data = { transactions: [purchase, returned, { ...returned, id: "return2", item: "Flour", total: 105, tax: 5 }] };
  const result = build("Purchase return register", data, date => date === "2026-12-08");
  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.rows[0].slice(4, 7), [2, 15, 315]);
  assert.equal(build("Purchase register", data, date => date === "2026-12-08").rows.length, 0);
});
test("reversed and cancelled transactions are not included", () => {
  const data = { transactions: [purchase, { ...returned, productionTransaction: "return-tx" }, { type: "Correction", correctionOnly: true, correctsTransaction: "return-tx" }, { ...purchase, purchaseId: "P2", status: "Cancelled" }] };
  assert.equal(build("Purchase return register", data).rows.length, 0);
  assert.equal(build("Purchase register", data).rows.length, 1);
  assert.equal(build("Purchase register", data).rows[0][6], 0);
});
test("draft report reads the saved entry structure and includes pending approval", () => {
  const result = build("Purchase drafts & approvals", { drafts: [{ id: "D1", status: "PendingApproval", entry: { date: "2026-12-08", supplier: "Vendor", invoice: "A1", lines: [{ quantity: 1 }] } }] });
  assert.deepEqual(result.rows[0], ["2026-12-08", "D1", "Vendor", "A1", 1, "Awaiting approval"]);
});
test("pending order items exclude drafts and completed lines, retaining units", () => {
  const order = { poNumber: "PO1", orderDate: "2026-12-08", vendor: "Vendor", status: "Partially received", lines: [{ name: "Rice", unit: "kg", quantity: 10, receivedQuantity: 3 }, { name: "Oil", quantity: 5, receivedQuantity: 5 }] };
  const result = build("Pending purchase order items", { orders: [order, { ...order, status: "Draft" }] });
  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.rows[0].slice(3, 8), ["Rice", "kg", 10, 3, 7]);
});
test("current low stock and GRN reporting use recorded values", () => {
  assert.equal(build("Low stock & reorder", { inventory: [{ name: "Rice", stock: 1, reorder: 5 }, { name: "Oil", stock: 8, reorder: 5 }] }).rows.length, 1);
  const result = build("Goods receipt register", { grns: [{ grnNo: "G1", date: "2026-12-08", supplierName: "Vendor", invoiceNo: "I1", billAmount: 120 }, { deletedAt: "2026-12-08", grnNo: "G2" }] });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0][4], 120);
});
