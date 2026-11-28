import test from "node:test";
import assert from "node:assert/strict";
import { reserveGlobalProductCode } from "./global-product-codes.js";

test("global code reservation uses a stable product identity and updates SKU, barcode, and linked PLU", async () => {
  const product = { id: "stable-id", sku: "10000", plu: "10000", name: "Tea", stock: 5 };
  const requests = [];
  const saved = await reserveGlobalProductCode("store-a", product, async (path, options) => {
    requests.push({ path, body: JSON.parse(options.body) });
    return { global: true, product_id: "stable-id", sku: "10024" };
  });
  assert.deepEqual(requests, [{ path: "/api/barcodes/store-a/allocate-sku/", body: { product_id: "stable-id", preferred: "" } }]);
  assert.equal(saved.sku, "10024");
  assert.equal(saved.internalBarcode, "10024");
  assert.equal(saved.plu, "10024");
  assert.equal(saved.globalSku, true);
  assert.equal(saved.stock, 5);
  assert.equal(product.sku, "10000");
});

test("a manual batch SKU is sent for global validation", async () => {
  const result = await reserveGlobalProductCode("B", { id: "batch", sku: "12345", plu: "10000" }, async (_, options) => {
    assert.equal(JSON.parse(options.body).preferred, "12345");
    return { global: true, product_id: "batch", sku: "12345" };
  }, "12345");
  assert.equal(result.plu, "10000");
});

test("failed or malformed reservations do not turn a provisional code into a product", async () => {
  const product = { id: "new", sku: "10000" };
  await assert.rejects(reserveGlobalProductCode("A", product, async () => { throw new Error("Offline"); }), /Offline/);
  for (const response of [{ sku: "10024" }, { global: true, product_id: "other", sku: "10024" }, { global: true, product_id: "new", sku: "123" }]) {
    await assert.rejects(reserveGlobalProductCode("A", product, async () => response), /did not confirm/);
  }
  assert.deepEqual(product, { id: "new", sku: "10000" });
});
