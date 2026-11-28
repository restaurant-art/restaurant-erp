import test from "node:test";
import assert from "node:assert/strict";
import { refundBillsForPos, refundableBillItems, selectedBillRefund, refundItemsWithReasons, refundReasonSummary } from "./pos-item-refund.js";

test("Restaurant POS refund picker includes table and restaurant bills but excludes ERP sales", () => {
  const bills = [
    { id: "restaurant", salesChannel: "Restaurant POS", orderType: "Dine-in" },
    { id: "table", salesChannel: "Restaurant POS", tableOrderId: "T1" },
    { id: "older", orderType: "Takeaway" },
    { id: "erp", salesChannel: "Supermarket POS", orderType: "Retail" },
  ];
  assert.deepEqual(refundBillsForPos(bills, "restaurant").map((bill) => bill.id), ["restaurant", "table", "older"]);
  assert.deepEqual(refundBillsForPos(bills, "supermarket").map((bill) => bill.id), ["erp"]);
});

test("refund selection uses saved bill total and blocks previously returned quantities", () => {
  const bill = { id: "BILL-1", total: 42, subtotal: 42.26, taxInclusive: true, items: [
    { id: "tea", name: "Tea", qty: 2, price: 10 },
    { id: "rice", name: "Rice", qty: 1, price: 22.26 },
  ] };
  const first = refundableBillItems(bill);
  assert.equal(first.reduce((sum, line) => sum + line.lineCents, 0), 4200);
  const selection = selectedBillRefund(first, { 0: 1, 1: 1 });
  assert.equal(selection.items.length, 2);
  assert.equal(selection.amount, 32.06);
  const after = refundableBillItems(bill, [{ billId: bill.id, items: selection.items, amount: selection.amount }]);
  assert.equal(after[0].available, 1);
  assert.equal(after[1].available, 0);
  assert.equal(selectedBillRefund(after, { 0: 1 }).amount, 9.94);
});

test("same-named lines remain separate and only selected quantities enter a refund", () => {
  const bill = { id: "BILL-2", total: 30, items: [
    { id: "tea", name: "Tea", qty: 1, price: 10, notes: "Hot" },
    { id: "tea", name: "Tea", qty: 1, price: 20, notes: "Iced" },
  ] };
  const result = selectedBillRefund(refundableBillItems(bill), { 1: 1 });
  assert.deepEqual(result.items.map(({ lineIndex, qty, amount }) => ({ lineIndex, qty, amount })),
    [{ lineIndex: 1, qty: 1, amount: 20 }]);
});

test("reasons follow bill lines even when products have the same name", () => {
  const items = [{ lineIndex: 0, name: "Tea", qty: 1 }, { lineIndex: 1, name: "Tea", qty: 2 }];
  const saved = refundItemsWithReasons(items, { 0: " Wrong temperature ", 1: "Spilled cup" });
  assert.deepEqual(saved.map(({ reason }) => reason), ["Wrong temperature", "Spilled cup"]);
  assert.equal(refundReasonSummary(saved, "Customer returned both"),
    "1 × Tea: Wrong temperature; 2 × Tea: Spilled cup | Customer returned both");
});
