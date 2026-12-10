import test from "node:test";
import assert from "node:assert/strict";
import { allocatePurchaseAmount, calculatePurchaseInvoice } from "./purchase-invoice-adjustments.js";

const line = (subtotal, taxRate, discount = 0, quantity = 1) => ({ subtotal, taxRate, discount, quantity,
  taxableSubtotal: subtotal - discount, netUnitCost: (subtotal - discount) / quantity });

test("the reported invoice deducts exactly 110 after GST and keeps older invoices unchanged", () => {
  const items = [line(900, 18), line(20, 18), line(10500, 5, 0, 50)];
  const original = calculatePurchaseInvoice(items);
  assert.equal(original.totals.total, 12110.6);
  const result = calculatePurchaseInvoice(items, { billDiscountBasis: "after_gst", billDiscountValue: 110 }, { strict: true });
  assert.equal(result.totals.taxableSubtotal, 11420);
  assert.equal(result.totals.tax, 690.6);
  assert.equal(result.totals.billDiscount, 110);
  assert.equal(result.totals.billDiscountTaxReduction, 0);
  assert.equal(result.totals.total, 12000.6);
  assert.equal(Number(result.lines.reduce((sum, item) => sum + item.total, 0).toFixed(2)), 12000.6);
  assert.equal(Number(result.lines.reduce((sum, item) => sum + item.billDiscount, 0).toFixed(2)), 110);
  result.lines.forEach((item, index) => {
    assert.equal(item.tax, original.lines[index].tax);
    assert.equal(item.receivedUnitCost, Number((item.total / item.quantity).toFixed(4)));
    assert.ok(item.netUnitCost < original.lines[index].netUnitCost);
  });
  const unsplit = calculatePurchaseInvoice(items, { billDiscountBasis: "after_gst", billDiscountValue: 110, billDiscountSplit: false }, { strict: true });
  assert.equal(unsplit.totals.total, 12000.6);
  unsplit.lines.forEach((item, index) => {
    assert.equal(item.receivedUnitCost, original.lines[index].receivedUnitCost);
    assert.equal(item.netUnitCost, original.lines[index].netUnitCost);
  });
  const historical = calculatePurchaseInvoice(items, { billDiscountValue: 110 });
  assert.equal(historical.totals.total, 11993.95);
  assert.equal(historical.totals.tax, 683.95);
  assert.equal(historical.totals.billDiscountTaxReduction, 6.65);
});

test("after-GST percentage uses item-discounted totals including taxed charges, then rounds", () => {
  const result = calculatePurchaseInvoice([line(200, 5, 20, 2), line(100, 18)], {
    billDiscountBasis: "after_gst", billDiscountType: "percent", billDiscountValue: 10,
    freightCharge: 50, freightGstRate: 18, otherCharges: 10, otherChargesGstRate: 5, roundOffMode: "nearest",
  }, { strict: true });
  assert.equal(result.totals.beforeBillDiscount, 376.5);
  assert.equal(result.totals.billDiscount, 37.65);
  assert.equal(result.totals.tax, 36.5);
  assert.equal(result.totals.beforeRoundOff, 338.85);
  assert.equal(result.totals.roundOff, 0.15);
  assert.equal(result.totals.total, 339);
  assert.equal(Number(result.lines.reduce((sum, item) => sum + item.total, 0).toFixed(2)), 339);
});

test("after-GST discounts handle full discounts, paise, zero-tax lines and validation", () => {
  const items = [line(1, 5), line(1, 18), line(1, 0)];
  for (const value of [0, 0.01, 0.05, 3.23]) {
    const result = calculatePurchaseInvoice(items, { billDiscountBasis: "after_gst", billDiscountValue: value }, { strict: true });
    assert.equal(result.totals.tax, 0.23);
    assert.equal(result.totals.total, Number((3.23 - value).toFixed(2)));
    assert.equal(Number(result.lines.reduce((sum, item) => sum + item.total, 0).toFixed(2)), result.totals.total);
    assert.ok(result.lines.every((item) => item.total >= 0));
  }
  assert.equal(calculatePurchaseInvoice([line(100, 0)], { billDiscountBasis: "after_gst", billDiscountValue: 10 }).totals.total, 90);
  assert.throws(() => calculatePurchaseInvoice(items, { billDiscountBasis: "after_gst", billDiscountValue: 3.24 }, { strict: true }), /cannot exceed/);
  assert.throws(() => calculatePurchaseInvoice(items, { billDiscountBasis: "invalid" }, { strict: true }), /valid bill discount application/);
});

test("bill discount is after item discounts and before mixed-rate GST", () => {
  const result = calculatePurchaseInvoice([line(200, 5, 20, 2), line(100, 18)], {
    billDiscountType: "percent", billDiscountValue: 10, freightCharge: 50, freightGstRate: 18,
    otherCharges: 10, otherChargesGstRate: 5,
  }, { strict: true });
  assert.equal(result.totals.discount, 20);
  assert.equal(result.totals.billDiscount, 28);
  assert.equal(result.totals.itemTax, 24.3);
  assert.equal(result.totals.freightTax, 9);
  assert.equal(result.totals.otherChargesTax, 0.5);
  assert.equal(result.totals.total, 345.8);
  assert.equal(Number(result.lines.reduce((sum, item) => sum + item.total, 0).toFixed(2)), 345.8);
  assert.deepEqual(result.lines.map((item) => item.billDiscount), [18, 10]);
});

test("amount discounts and paise allocations reconcile exactly across multiple lines", () => {
  assert.deepEqual(allocatePurchaseAmount(0.05, [1, 1, 1]), [0.02, 0.02, 0.01]);
  const result = calculatePurchaseInvoice([line(1, 5), line(1, 18), line(1, 0)], {
    billDiscountValue: 0.05, freightCharge: 0.07, freightGstRate: 18,
  }, { strict: true });
  for (const [field, total] of [["billDiscount", 0.05], ["freightCharge", 0.07], ["freightTax", 0.01]]) {
    assert.equal(Number(result.lines.reduce((sum, item) => sum + item[field], 0).toFixed(2)), total);
  }
  assert.equal(Number(result.lines.reduce((sum, item) => sum + item.total, 0).toFixed(2)), result.totals.total);
});

test("freight and other charges split independently without changing the invoice total or GST", () => {
  const items = [line(100, 5, 0, 2), line(300, 18, 0, 3)];
  const charges = { billDiscountBasis: "after_gst", billDiscountValue: 20, billDiscountSplit: false,
    freightCharge: 40, freightGstRate: 18, otherCharges: 12, otherChargesGstRate: 5 };
  const allSplit = calculatePurchaseInvoice(items, charges, { strict: true });
  for (const [freightSplit, otherChargesSplit] of [[false, true], [true, false], [false, false]]) {
    const result = calculatePurchaseInvoice(items, { ...charges, freightSplit, otherChargesSplit }, { strict: true });
    assert.equal(result.totals.total, allSplit.totals.total);
    assert.equal(result.totals.tax, allSplit.totals.tax);
    assert.equal(result.totals.freightSplit, freightSplit);
    assert.equal(result.totals.otherChargesSplit, otherChargesSplit);
    assert.equal(Number(result.lines.reduce((sum, item) => sum + item.freightCharge, 0).toFixed(2)), freightSplit ? 40 : 0);
    assert.equal(Number(result.lines.reduce((sum, item) => sum + item.otherCharges, 0).toFixed(2)), otherChargesSplit ? 12 : 0);
    result.lines.forEach((item, index) => {
      const base = calculatePurchaseInvoice([items[index]], { billDiscountBasis: "after_gst", billDiscountSplit: false }).lines[0];
      if (!freightSplit && !otherChargesSplit) assert.equal(item.receivedUnitCost, base.receivedUnitCost);
    });
  }
  assert.equal(allSplit.totals.freightSplit, true);
  assert.equal(allSplit.totals.otherChargesSplit, true);
});

test("a split bill discount cannot make an item negative when charges stay at invoice level", () => {
  const result = calculatePurchaseInvoice([line(100, 0)], { billDiscountBasis: "after_gst", billDiscountValue: 110,
    billDiscountSplit: true, freightCharge: 20, freightSplit: false }, { strict: true });
  assert.equal(result.totals.total, 10);
  assert.equal(result.totals.billDiscountAllocated, 100);
  assert.equal(result.lines[0].total, 0);
  assert.equal(result.lines[0].receivedUnitCost, 0);
});

test("zero adjustments preserve historical receiving cost rounding", () => {
  const result = calculatePurchaseInvoice([line(100, 5, 0, 3)], {});
  assert.equal(result.totals.total, 105);
  assert.equal(result.lines[0].netUnitCost, 100 / 3);
  assert.equal(result.lines[0].receivedUnitCost, 35);
  assert.equal(result.totals.billDiscount, 0);
});

test("full bill discount allows separately taxed freight and charges", () => {
  const result = calculatePurchaseInvoice([line(100, 18)], { billDiscountType: "percent", billDiscountValue: 100, freightCharge: 10, freightGstRate: 5 }, { strict: true });
  assert.equal(result.totals.itemTax, 0);
  assert.equal(result.totals.total, 10.5);
  assert.equal(result.lines[0].receivedUnitCost, 10.5);
});

test("invalid adjustments cannot be submitted and previews provide errors", () => {
  for (const adjustments of [{ billDiscountValue: 101 }, { billDiscountType: "percent", billDiscountValue: 101 },
    { freightCharge: -1 }, { otherCharges: "NaN" }, { freightGstRate: 101 }, { billDiscountType: "unknown" }]) {
    assert.throws(() => calculatePurchaseInvoice([line(100, 5)], adjustments, { strict: true }));
    assert.ok(calculatePurchaseInvoice([line(100, 5)], adjustments).errors.length);
  }
});

test("automatic rounding handles both directions and half-rupee totals after tax", () => {
  for (const [amount, rate, before, adjustment, total] of [[100.2, 5, 105.21, -0.21, 105], [100.6, 5, 105.63, 0.37, 106], [100.5, 0, 100.5, 0.5, 101]]) {
    const unrounded = calculatePurchaseInvoice([line(amount, rate)]);
    const result = calculatePurchaseInvoice([line(amount, rate)], { roundOffMode: "nearest" }, { strict: true });
    assert.equal(result.totals.beforeRoundOff, before);
    assert.equal(result.totals.roundOff, adjustment);
    assert.equal(result.totals.total, total);
    assert.equal(result.lines[0].total, total);
    assert.equal(result.lines[0].receivedUnitCost, unrounded.lines[0].receivedUnitCost);
    assert.equal(result.totals.tax, unrounded.totals.tax);
  }
});

test("manual round off reconciles multiple lines without changing their costs or GST", () => {
  const items = [line(100, 5), line(80, 18), line(20, 0)];
  const charges = { billDiscountValue: 10, freightCharge: 20, freightGstRate: 18 };
  const unrounded = calculatePurchaseInvoice(items, charges);
  for (const adjustment of [-0.49, 0.49]) {
    const result = calculatePurchaseInvoice(items, { ...charges, roundOffMode: "manual", roundOffValue: adjustment }, { strict: true });
    assert.equal(Number(result.lines.reduce((sum, item) => sum + item.roundOff, 0).toFixed(2)), adjustment);
    assert.equal(Number(result.lines.reduce((sum, item) => sum + item.total, 0).toFixed(2)), result.totals.total);
    assert.equal(result.totals.total, Number((unrounded.totals.total + adjustment).toFixed(2)));
    result.lines.forEach((item, index) => {
      assert.equal(item.receivedUnitCost, unrounded.lines[index].receivedUnitCost);
      assert.equal(item.netUnitCost, unrounded.lines[index].netUnitCost);
      assert.equal(item.tax, unrounded.lines[index].tax);
    });
  }
});

test("round off is optional and invalid values cannot be submitted", () => {
  assert.equal(calculatePurchaseInvoice([line(100.2, 5)]).totals.total, 105.21);
  assert.equal(calculatePurchaseInvoice([line(100.2, 5)], { roundOffMode: "none", roundOffValue: 0.5 }).totals.roundOff, 0);
  for (const adjustments of [{ roundOffMode: "unknown" }, { roundOffMode: "manual", roundOffValue: "NaN" }, { roundOffMode: "manual", roundOffValue: -106 }]) {
    assert.throws(() => calculatePurchaseInvoice([line(100, 5)], adjustments, { strict: true }));
    assert.ok(calculatePurchaseInvoice([line(100, 5)], adjustments).errors.length);
  }
});
