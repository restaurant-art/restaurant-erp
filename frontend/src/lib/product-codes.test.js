import assert from "node:assert/strict";
import test from "node:test";
import { isFiveDigitProductCode, nextProductCode, productCodeInUse } from "./product-codes.js";

test("new SKU uses a free five-digit barcode across product identifiers", () => {
  const products = [
    { id: "old", sku: "001", internalBarcode: "10000" },
    { id: "ean", barcode: "10001", eanMrpOptions: [{ barcode: "10002" }] },
    { id: "batch", sku: "10003", plu: "10003" },
  ];
  assert.equal(nextProductCode(products), "10004");
  assert.equal(nextProductCode(products, "", ["10004"]), "10005");
  assert.equal(productCodeInUse(products, "10002"), true);
  assert.equal(productCodeInUse(products, "10003", "batch"), false);
  assert.equal(isFiveDigitProductCode("10004"), true);
  assert.equal(isFiveDigitProductCode("004"), false);
});

test("an old SKU scan alias remains reserved after product codes are normalized", () => {
  const products = [{ id: "old", sku: "10001", internalBarcode: "10001", legacySkuBarcodes: ["10000", "001"] }];
  assert.equal(nextProductCode(products), "10002");
  assert.equal(productCodeInUse(products, "10000"), true);
  assert.equal(productCodeInUse(products, "10000", "old"), false);
});
