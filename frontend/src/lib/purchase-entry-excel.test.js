import assert from "node:assert/strict";
import test from "node:test";
import { reviewPurchaseEntryRows } from "./purchase-entry-excel.js";

const headers = ["SKU", "Quantity", "Purchase unit (optional)", "Cost / unit", "Discount % (optional)", "Selling / unit (optional)", "GST % (optional)"];
const product = { id: "rice", sku: "10002", name: "Matta Rice", unit: "pcs", gstRate: 5 };

test("purchase Excel lines resolve SKU and numeric fields without saving", () => {
  const result = reviewPurchaseEntryRows([
    { number: 1, cells: headers },
    { number: 2, cells: ["10002", "12", "PCS", "230", "2.5%", "329", "5%"] },
  ], [product]);
  assert.equal(result.length, 1);
  assert.equal(result[0].product, product);
  assert.equal(result[0].quantity, "12");
  assert.equal(result[0].discountPercent, "2.5");
  assert.deepEqual(result[0].errors, []);
});

test("purchase Excel rejects unknown products and invalid amounts", () => {
  const result = reviewPurchaseEntryRows([
    { number: 1, cells: headers },
    { number: 2, cells: ["99999", "0", "", "bad", "101", "", ""] },
  ], [product]);
  assert.match(result[0].errors.join("; "), /not in Product Master/);
  assert.match(result[0].errors.join("; "), /Quantity/);
  assert.match(result[0].errors.join("; "), /Cost \/ unit/);
  assert.match(result[0].errors.join("; "), /Discount %/);
});
