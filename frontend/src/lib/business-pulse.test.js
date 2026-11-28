import test from "node:test";
import assert from "node:assert/strict";
import { buildBusinessPulse, updateBusinessTargets } from "./business-pulse.js";
import { buildFinanceReport } from "./finance-reports.js";

test("Business Overview separates daily sales and returns, including returns for earlier wholesale bills", () => {
  const salesLedger = [
    { id: "retail", completedAt: "2026-11-27T10:00:00", pricingMode: "Retail", payment: "Cash", total: 100 },
    { id: "wholesale", completedAt: "2026-11-27T11:00:00", pricingMode: "Wholesale", payment: "Split", splitPayments: [{ method: "Cash", amount: 80 }, { method: "UPI", amount: 120 }], total: 200 },
    { id: "old-wholesale", completedAt: "2026-11-26T12:00:00", pricingMode: "Wholesale", payment: "UPI", total: 150 },
  ];
  const refundLedger = [
    { billId: "retail", createdAt: "2026-11-27T13:00:00", payment: "Cash", amount: 10 },
    { billId: "old-wholesale", createdAt: "2026-11-27T14:00:00", payment: "UPI", amount: 30 },
  ];
  const summary = buildBusinessPulse({
    now: new Date("2026-11-27T12:00:00"),
    sales: salesLedger,
    refunds: refundLedger,
    inventory: [
      { id: "out", stock: 0, reorder: 2 },
      { id: "low", stock: 3, reorder: 4 },
      { id: "healthy", stock: 10, reorder: 2 },
      { id: "batch", parentProductId: "healthy", stock: 5 },
      { id: "inactive", status: "Inactive", stock: 0 },
    ],
  });
  assert.deepEqual([summary.current.gross, summary.current.returned, summary.current.net, summary.current.bills], [300, 40, 260, 2]);
  assert.deepEqual([summary.current.wholesaleGross, summary.current.wholesaleReturned, summary.current.wholesaleNet], [200, 30, 170]);
  assert.equal(summary.current.cashSales, 170);
  assert.equal(summary.stockAlerts, 2);
  assert.deepEqual(summary.stock, { out: 1, low: 1 });
  assert.equal(summary.bankBalance, null);
  assert.equal(summary.week.at(-1).net, 260);
  const wholesaleReport = buildFinanceReport("Wholesale Sales & Returns", { salesLedger, refundLedger }, summary.activity.today);
  assert.equal(wholesaleReport.records.reduce((sum, row) => sum + row.rawValues[3], 0), summary.current.wholesaleNet);
});

test("Fund figures come from configured bank accounts and posted petty cash journals", () => {
  const summary = buildBusinessPulse({
    now: new Date("2026-11-27T12:00:00"),
    banks: [{ accountName: "Main bank", openingBalance: 1000, status: "Active", isPrimary: true }],
    sales: [{ id: "sale", completedAt: "2026-11-27T10:00:00", payment: "UPI", total: 200 }],
    journals: [
      { status: "Posted", lines: [{ account: "Petty Cash", debit: 75 }, { account: "Cash", credit: 75 }] },
      { status: "Draft", lines: [{ account: "Petty Cash", debit: 500 }] },
    ],
  });
  assert.equal(summary.bankBalance, 1200);
  assert.equal(summary.bankCount, 1);
  assert.equal(summary.pettyCashMovement, 75);
  assert.equal(summary.current.cashSales, 0);
});

test("Business Overview purchase and target periods use posted invoices and net sales", () => {
  const summary = buildBusinessPulse({
    now: new Date("2026-11-27T12:00:00"),
    sales: [
      { id: "nov", completedAt: "2026-11-27T10:00:00", total: 500 },
      { id: "oct", completedAt: "2026-10-04T10:00:00", total: 200 },
      { id: "prior-fy", completedAt: "2026-03-31T10:00:00", total: 1000 },
    ],
    refunds: [{ createdAt: "2026-11-27T11:00:00", amount: 50 }],
    inventoryTransactions: [
      { id: "line-1", purchaseId: "P-1", type: "Purchase", status: "Posted", date: "2026-11-27", total: 100, supplier: "A", invoice: "I-1" },
      { id: "line-2", purchaseId: "P-1", type: "Purchase", status: "Posted", date: "2026-11-27", total: 50, supplier: "A", invoice: "I-1" },
      { id: "draft", purchaseId: "P-2", type: "Purchase", status: "Draft", date: "2026-11-27", total: 999 },
      { id: "prior", purchaseId: "P-3", type: "Purchase", status: "Posted", date: "2026-06-01", total: 80 },
    ],
    targets: { months: { "2026-11": 900 }, financialYears: { "2026-2027": 1200 } },
  });
  assert.deepEqual([summary.activity.today.purchaseTotal, summary.activity.month.purchaseTotal, summary.activity.year.purchaseTotal], [150, 150, 230]);
  assert.deepEqual([summary.activity.today.purchaseCount, summary.activity.year.purchaseCount], [1, 2]);
  assert.equal(summary.activity.month.netSales, 450);
  assert.equal(summary.activity.year.netSales, 650);
  assert.equal(summary.activity.today.purchaseToSalesPercent, 150 / 450 * 100);
  assert.equal(summary.targets.monthlyProgress, 50);
  assert.equal(summary.targets.annualProgress, 650 / 1200 * 100);
  assert.deepEqual([summary.activity.year.from, summary.activity.year.to], ["2026-04-01", "2026-11-27"]);
});

test("clearing a target removes only that period and keeps earlier targets", () => {
  const current = { months: { "2026-10": 500, "2026-11": 100020 }, financialYears: { "2026-2027": 200000 } };
  const updated = updateBusinessTargets(current, {
    monthKey: "2026-11", yearKey: "2026-2027", monthlyTarget: 0, annualTarget: 200000,
  });
  assert.deepEqual(updated.months, { "2026-10": 500 });
  assert.deepEqual(updated.financialYears, { "2026-2027": 200000 });
  assert.equal(current.months["2026-11"], 100020);
});

test("Cash and purchase drilldowns reconcile with the dashboard period", () => {
  const salesLedger = [
    { id: "cash", completedAt: "2026-11-27T10:00:00", payment: "Cash", total: 100 },
    { id: "split", completedAt: "2026-11-27T11:00:00", payment: "Split", splitPayments: [{ method: "Cash", amount: 80 }, { method: "UPI", amount: 120 }], total: 200 },
  ];
  const refundLedger = [{ id: "return", billId: "cash", createdAt: "2026-11-27T12:00:00", payment: "Cash", amount: 10 }];
  const purchaseTransactions = [
    { id: "p1", purchaseId: "P-1", type: "Purchase", status: "Posted", date: "2026-11-27", total: 150 },
    { id: "p2", purchaseId: "P-2", type: "Purchase", status: "draft", date: "2026-11-27", total: 999 },
    { id: "old", purchaseId: "P-3", type: "Purchase", status: "Posted", date: "2026-10-27", total: 75 },
  ];
  const summary = buildBusinessPulse({ now: new Date("2026-11-27T12:00:00"), sales: salesLedger, refunds: refundLedger, inventoryTransactions: purchaseTransactions });
  const period = summary.activity.today;
  const cashReport = buildFinanceReport("Cash Sales & Refunds", { salesLedger, refundLedger }, period);
  const purchaseReport = buildFinanceReport("GST Purchase Register", { purchaseTransactions }, period);
  assert.equal(cashReport.records.reduce((sum, row) => sum + row.rawValues[3], 0), summary.current.cashSales);
  assert.equal(purchaseReport.records.reduce((sum, row) => sum + row.rawValues[5], 0), period.purchaseTotal);
  assert.equal(purchaseReport.records.length, period.purchaseCount);
});
