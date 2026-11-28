import test from "node:test";
import assert from "node:assert/strict";
import { allocateReturnSources, remainingReturnSources, refundPayoutMethods, returnPaymentSources } from "./pos-return-payment.js";

const bill = { id: "B1", orderNumber: "O1", payment: "Split", total: 500, splitPayments: [{ method: "Cash", amount: 200 }, { method: "UPI", amount: 200 }, { method: "Credit", amount: 100 }] };

test("wallet and exchange returns automatically draw from paid portions of a split bill", () => {
  assert.deepEqual(returnPaymentSources(bill), [{ method: "Cash", amount: 200 }, { method: "UPI", amount: 200 }, { method: "Credit", amount: 100 }]);
  assert.deepEqual(allocateReturnSources(bill, [], 250, "Wallet").sourceAllocations, [{ method: "Cash", amount: 200 }, { method: "UPI", amount: 50 }]);
  assert.ok(allocateReturnSources(bill, [], 401, "Exchange").error);
});

test("all settlement types and legacy refunds share source balances", () => {
  const ledger = [
    { billId: "B1", payment: "Store wallet", sourceAllocations: [{ method: "Cash", amount: 100 }, { method: "UPI", amount: 50 }], amount: 150 },
    { billId: "O1", originalPayment: "Cash", payment: "Card", amount: 50 },
  ];
  assert.deepEqual(remainingReturnSources(bill, ledger), [{ method: "Cash", amount: 50 }, { method: "UPI", amount: 150 }, { method: "Credit", amount: 100 }]);
  assert.deepEqual(allocateReturnSources(bill, ledger, 200, "Cash").sourceAllocations, [{ method: "Cash", amount: 50 }, { method: "UPI", amount: 150 }]);
  assert.ok(allocateReturnSources(bill, ledger, 201, "Cash").error);
});

test("credit refunds only reduce unpaid credit, while all ordinary payout choices are available", () => {
  assert.deepEqual(refundPayoutMethods, ["Cash", "UPI", "Card", "Bank Transfer", "Wallet", "Credit", "Original Payment Method", "Split Payment"]);
  assert.deepEqual(allocateReturnSources(bill, [], 100, "Credit").sourceAllocations, [{ method: "Credit", amount: 100 }]);
  assert.ok(allocateReturnSources(bill, [], 101, "Credit").error);
  assert.ok(allocateReturnSources({ id: "B2", payment: "Credit", creditAmount: 100, total: 100 }, [], 10, "Wallet").error);
  assert.deepEqual(allocateReturnSources(bill, [], 300, "Original Payment Method").sourceAllocations, [
    { method: "Cash", amount: 200 }, { method: "UPI", amount: 100 },
  ]);
  assert.deepEqual(allocateReturnSources(bill, [], 500, "Split Payment").sourceAllocations, [
    { method: "Cash", amount: 200 }, { method: "UPI", amount: 200 }, { method: "Credit", amount: 100 },
  ]);
  assert.ok(allocateReturnSources(bill, [], 501, "Split Payment").error);
});

test("wallet redemption on a mixed bill remains returnable", () => {
  const mixed = { id: "B3", payment: "Cash", total: 300, paidAmount: 100, walletRedemption: 200 };
  assert.deepEqual(returnPaymentSources(mixed), [{ method: "Cash", amount: 100 }, { method: "Wallet", amount: 200 }]);
  assert.deepEqual(allocateReturnSources(mixed, [], 250, "UPI").sourceAllocations, [{ method: "Cash", amount: 100 }, { method: "Wallet", amount: 150 }]);
});
