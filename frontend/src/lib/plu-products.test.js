import assert from "node:assert/strict";
import test from "node:test";
import { addProductToPlu, listPluProducts, nextAvailableProductPlu, nextProductPlu, productPluError, updateProductPlu } from "./plu-products.js";

const products = [
  { id: "p2", name: "Rice", sku: "002", pluEnabled: true, plu: "12", category: "Dry goods" },
  { id: "p1", name: "Apple", sku: "001", pluEnabled: true, plu: "2", category: "Produce", weightMachineEnabled: true },
  { id: "p3", name: "Tea", sku: "003", pluEnabled: false, plu: "", category: "Beverages" },
  { id: "batch", parentProductId: "p1", name: "Apple - batch", pluEnabled: true, plu: "2" },
];

test("editing a PLU updates its product and batches and rejects occupied padded codes", () => {
  assert.match(productPluError(products, "p1", "012"), /already used/);
  assert.match(productPluError(products, "p1", "ABC"), /digits/);
  assert.equal(productPluError(products, "p1", "2"), "");
  assert.equal(updateProductPlu(products, "p1", "12"), products);
  const edited = updateProductPlu(products, "p1", "007", "today");
  assert.equal(edited.find((item) => item.id === "p1").plu, "007");
  assert.equal(edited.find((item) => item.id === "batch").plu, "007");
  assert.equal(edited.find((item) => item.id === "p2").plu, "12");
});

test("PLU product list contains enabled parent products without batch duplicates", () => {
  assert.deepEqual(listPluProducts(products).map((item) => item.id), ["p1", "p2"]);
});

test("PLU product list searches product identity and classification fields", () => {
  assert.deepEqual(listPluProducts(products, "produce").map((item) => item.name), ["Apple"]);
  assert.deepEqual(listPluProducts(products, "12").map((item) => item.name), ["Rice"]);
});

test("adding a product to PLU assigns the next free number and updates its batches", () => {
  const timestamp = "2026-10-22T10:00:00.000Z";
  const updated = addProductToPlu(products, "p3", timestamp);
  const product = updated.find((item) => item.id === "p3");
  assert.equal(product.pluEnabled, true);
  assert.equal(product.plu, "1");
  assert.equal(updated.find((item) => item.id === "batch").plu, "2");
  assert.equal(product.updatedAt, timestamp);
});

test("enabling PLU later starts from 1 even when the SKU is five digits", () => {
  assert.equal(nextProductPlu([{ id: "tea", sku: "10000", internalBarcode: "10000", pluEnabled: false }], "tea"), "1");
});

test("PLU numbering treats padded codes as the same number and skips used codes", () => {
  const items = [
    { id: "one", sku: "10000", pluEnabled: true, plu: "001" },
    { id: "two", sku: "10001", pluEnabled: true, plu: "2" },
    { id: "three", sku: "10002", pluEnabled: false, plu: "" },
  ];
  assert.equal(nextProductPlu(items, "three"), "3");
  assert.equal(nextAvailableProductPlu(items), "3");
});
