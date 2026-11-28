import test from "node:test";
import assert from "node:assert/strict";
import { buildDashboardOperationalReports, sortOperationalReportsByPriority } from "./dashboard-operational-reports.js";
import { operationalReportTable } from "./dashboard-report-details.js";

test("operational reports show active priority items first and zero items last", () => {
  const reports = [
    { id: "zero-critical", count: 0, tone: "critical" },
    { id: "active-neutral", count: 1, tone: "neutral" },
    { id: "active-warning-small", count: 1, tone: "warning" },
    { id: "active-critical", count: 1, tone: "critical" },
    { id: "active-warning-large", count: 5, tone: "warning" },
    { id: "zero-warning", count: 0, tone: "warning" },
  ];

  assert.deepEqual(sortOperationalReportsByPriority(reports).map((report) => report.id), [
    "active-critical",
    "active-warning-large",
    "active-warning-small",
    "active-neutral",
    "zero-critical",
    "zero-warning",
  ]);
  assert.equal(reports[0].id, "zero-critical");
});

test("an explicit report priority overrides its visual tone", () => {
  const reports = [
    { id: "critical", count: 2, tone: "critical" },
    { id: "business-priority", count: 1, tone: "neutral", priority: 10 },
  ];
  assert.deepEqual(sortOperationalReportsByPriority(reports).map((report) => report.id), ["business-priority", "critical"]);
});

test("dashboard operational reports use live stock, purchase, sales, and shift records", () => {
  const reports = buildDashboardOperationalReports({
    inventory: [
      { id: "negative", name: "Negative", stock: -2, cost: 10, sellingPrice: 8, status: "Active" },
      { id: "expired", name: "Expired", stock: 3, cost: 0, sellingPrice: 5, barcode: "100", expiryDate: "2026-10-01", status: "Active" },
      { id: "inactive", name: "Inactive", stock: 0, status: "Inactive" },
    ],
    purchaseOrders: [{ id: "draft", status: "Draft" }, { id: "approval", status: "Submitted for approval" }, { id: "approved", status: "Approved" }],
    purchaseDrafts: [{ id: "bill", status: "PendingApproval" }],
    inventoryTransactions: [{ type: "Purchase", purchaseId: "GRN-1", itemId: "expired", total: 50, supplier: "A", invoice: "1" }],
    goodsReceipts: [{ id: "grn", grnNo: "GRN-0001" }, { id: "deleted-grn", deletedAt: "2026-10-21" }],
    vendorPayments: [{ purchaseId: "GRN-1", amount: 20, status: "Paid" }],
    shifts: [{ id: "open" }, { id: "closed", closedAt: "2026-10-22" }],
    sales: [{ id: "sale", orderType: "Delivery", payment: "Credit" }],
    now: new Date("2026-10-23T12:00:00"),
  });
  const count = (id) => reports.find((report) => report.id === id)?.count;
  assert.equal(reports.length, 29);
  assert.equal(count("bill-approval"), 2);
  assert.equal(count("open-counters"), 1);
  assert.equal(count("negative-stock"), 1);
  assert.equal(count("expired-stock"), 1);
  assert.equal(count("bill-dues"), 1);
  assert.equal(count("grn"), 1);
  assert.equal(count("delivery-credit"), 1);
  assert.equal(count("po-drafts"), 1);
});

test("negative stock dashboard report counts product totals and links to the negative stock filter", () => {
  const report = buildDashboardOperationalReports({ inventory: [
    { id: 'negative', stock: -5 },
    { id: 'negative-batch', parentProductId: 'negative', stock: 2 },
    { id: 'positive', stock: 6 },
    { id: 'positive-batch', parentProductId: 'positive', stock: -2 },
  ] }).find((item) => item.id === 'negative-stock');
  assert.equal(report.count, 1);
  assert.equal(report.view, 'negative-stock');
});

test("Sales receipts opens the all-date register while today's sales itemizes the local day's sales and refunds", () => {
  const older = Array.from({ length: 23 }, (_, i) => ({ id: "older-" + i, storeId: "A", total: 10, createdAt: "2026-11-26T23:59:59" }));
  const reports = buildDashboardOperationalReports({
    storeId: "A", now: new Date("2026-11-27T12:25:00"),
    sales: [...older, { id: "current", storeId: "A", total: 42, createdAt: "2026-11-26T23:00:00", completedAt: "2026-11-27T00:01:00" },
      { id: "unrelated", storeId: "B", total: 700, createdAt: "2026-11-27T10:00:00" },
      ...["Draft", "Cancelled", "Reversed"].map((status) => ({ id: status, storeId: "A", status, total: 50 })),
      { id: "training", storeId: "A", training: true, total: 100 }],
    refunds: [{ id: "refund", storeId: "A", billId: "older-1", date: "2026-11-27", amount: 5.25 }],
  });
  const receipts = reports.find((entry) => entry.id === "sales-receipts");
  assert.equal(receipts.registerRange, "All");
  assert.equal(receipts.view, "Daily sales");
  assert.equal(receipts.count, 24);
  const today = reports.find((entry) => entry.id === "today-sales");
  assert.equal(today.count, 36.75);
  assert.deepEqual(operationalReportTable(today).rows.map((row) => [row[0], row[1], row[4]]),
    [["current", "Sale", 42], ["older-1", "Refund", -5.25]]);
});

test("all 29 cards open the matching register or a table built only from the records counted", () => {
  const inventory = [
    { id: "item", name: "Tea", sku: "10001", status: "Active", stock: -2, reorder: 2, cost: 6, sellingPrice: 4, minimumSellingPrice: 5, schemePrice: 3 },
    { id: "expired", name: "Spice", stock: 3, expiryDate: "2026-11-26", cost: 0 },
    { id: "through-today", name: "Valid today", stock: 3, expiryDate: "2026-11-27", cost: 5 },
    { id: "old", status: "Discontinued", name: "Old tea", stock: 10 },
  ];
  const reports = buildDashboardOperationalReports({
    storeId: "A", now: new Date("2026-11-27T12:00:00"), inventory,
    sales: [{ id: "S", createdAt: "2026-11-27T09:20:00", total: 60, orderType: "Delivery", payment: "Split", splitPayments: [{ method: "Credit", amount: 10 }] }],
    shifts: [{ id: "overnight", openedAt: "2026-11-26" }, { id: "needs-close", closedAt: "2026-11-26" }, { id: "done", closedAt: "2026-11-25", reconciledAt: "2026-11-26" }],
    purchaseOrders: ["Approved", "Partially received", "Draft", "Requested", "Sent", "Closed"].map((status) => ({ id: status, status })),
    purchaseDrafts: [{ id: "D", status: "PendingApproval", entry: { supplier: "Vendor", invoice: "INV" } }],
    supplierDocuments: [{ id: "service", type: "Service invoice", status: "Pending" }],
    financeReceipts: [{ id: "paper", paperReceipt: true }, { id: "other" }],
    kitchenTickets: [{ id: "K1", status: "New" }, { id: "K2", status: "Ready" }, { id: "K3", status: "Completed" }],
    inventoryTransactions: [{ id: "1", type: "Purchase", purchaseId: "P1", total: 50 },
      { id: "2", type: "Purchase", purchaseId: "P1", total: 20 }, { id: "3", type: "Purchase Return", status: "Pending" },
      { id: "T1", type: "Transfer", status: "Draft" }, { id: "T2", type: "Transfer", status: "In transit" }],
    vendorPayments: [{ purchaseId: "P1", status: "Paid", amount: 25 }],
    goodsReceipts: [{ grnNo: "GRN-0001", billAmount: 40 }, { grnNo: "GRN-0002", deletedAt: "2026-11-26" }],
  });
  const byId = Object.fromEntries(reports.map((card) => [card.id, card]));
  assert.equal(Object.keys(byId).length, 29);
  for (const card of reports) {
    assert.ok(card.count > 0, card.id);
    if (card.registerRange) {
      assert.ok(["Open counter shifts", "Daily sales"].includes(card.view));
      assert.equal(card.count, card.records.length);
    } else {
      const detail = operationalReportTable(card, inventory);
      assert.equal(detail.rows.length, card.records.length, card.id);
      assert.equal(card.id === "today-sales" ? detail.rows.reduce((total, row) => total + row[4], 0) : detail.rows.length, card.count, card.id);
      assert.ok(detail.rows.every((row) => row.length === detail.columns.length), card.id);
    }
  }
  assert.deepEqual(byId["po-awaiting"].records.map((po) => po.id), ["Approved", "Partially received"]);
  assert.deepEqual(byId["closing-review"].records.map((shift) => shift.id), ["needs-close"]);
  assert.deepEqual(byId["expired-stock"].records.map((item) => item.id), ["expired"]);
  assert.equal(operationalReportTable(byId["bill-dues"]).rows[0][6], 45);
  assert.equal(operationalReportTable(byId["delivery-credit"]).rows[0][5], 10);
  assert.equal(operationalReportTable(byId.grn).rows[0][0], "GRN-0001");
});
