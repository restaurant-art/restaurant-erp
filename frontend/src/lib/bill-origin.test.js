import test from "node:test";
import assert from "node:assert/strict";
import { billOrigin } from "./bill-origin.js";

test("table origin takes precedence over the POS used to settle it", () => {
  assert.deepEqual(billOrigin({ tableOrderId: "T1", salesChannel: "Restaurant POS", waiter: "Waiter A", cashier: "Cashier B" }),
    { source: "Table order", orderedBy: "Waiter A", cashier: "Cashier B" });
});
test("distinguishes direct ERP, restaurant and QR sales", () => {
  assert.equal(billOrigin({ salesChannel: "Supermarket POS" }).source, "ERP POS");
  assert.equal(billOrigin({ salesChannel: "Restaurant POS", cashier: "A" }).orderedBy, "A");
  assert.equal(billOrigin({ tableName: "T2", waiter: "QR customer" }).source, "QR table order");
});
test("missing historical staff or source is not invented", () => {
  assert.equal(billOrigin({}).source, "Not recorded");
  assert.equal(billOrigin({ tableName: "T2", cashier: "B" }).orderedBy, "Not recorded");
});
