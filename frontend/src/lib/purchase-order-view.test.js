import test from "node:test";
import assert from "node:assert/strict";
import { filterAndSortPurchaseOrders, purchaseOrderFilterValue, purchaseOrderHiddenColumns, PURCHASE_ORDER_COLUMNS, PURCHASE_ORDER_DEFAULT_HIDDEN } from "./purchase-order-view.js";

const orders = [
  { id: "A", poNumber: "PO-2", vendor: "Vendor 2", status: "Approved", orderDate: "2026-12-04", expectedDate: "2026-12-06", total: "100", itemCount: 2, reference: "QUOTE-1", lines: [{ itemName: "Rice", sku: "10001" }, { itemName: "Oil", sku: "10002" }] },
  { id: "B", poNumber: "PO-10", vendor: "Vendor 10", status: "Draft", orderDate: "2026-12-05", expectedDate: "", total: "20", itemCount: 1, lines: [{ itemName: "Rice", sku: "10001" }] },
  { id: "C", poNumber: "PO-1", vendor: "Vendor 2", status: "Approved", orderDate: "2026-12-03", expectedDate: "2026-12-04", total: "2000", itemCount: 1, lines: [{ itemName: "Flour", sku: "10003" }] },
];
const ids = (rows) => rows.map((row) => row.id);
test("purchase filters combine vendor, status, date and products within an order", () => {
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { filters: { vendor: "Vendor 2", status: "Approved", expectedDate: "2026-12-06", product: "Oil", sku: "10002" } })), ["A"]);
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { filters: { orderDate: "2026-12-05", expectedDate: "Not set" } })), ["B"]);
  assert.deepEqual(purchaseOrderFilterValue({ lines: [{ itemName: "Rice", sku: "1" }, { itemName: "Rice", sku: "1" }] }, "product"), ["Rice"]);
});
test("order search includes product names, SKU and supplier reference", () => {
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { query: " 10002 " })), ["A"]);
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { query: "rice" })), ["A", "B"]);
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { query: "quote-1" })), ["A"]);
});
test("delivery filters distinguish overdue, due today and completed orders", () => {
  const today = "2026-12-05";
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { filters: { deliveryStatus: "Overdue" }, today })), ["C"]);
  assert.equal(purchaseOrderFilterValue({ expectedDate: today, status: "Approved" }, "deliveryStatus", today), "Due today");
  assert.equal(purchaseOrderFilterValue({ expectedDate: "2026-01-01", status: "Closed" }, "deliveryStatus", today), "Closed");
  assert.equal(purchaseOrderFilterValue({ expectedDate: "", status: "Draft" }, "deliveryStatus", today), "Not scheduled");
});
test("purchase sorting uses numeric totals, natural PO numbers and date order", () => {
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { sort: "total:asc" })), ["B", "A", "C"]);
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { sort: "poNumber:asc" })), ["C", "A", "B"]);
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { sort: "orderDate:desc" })), ["B", "A", "C"]);
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { sort: "itemCount:desc" })), ["A", "B", "C"]);
  assert.deepEqual(ids(orders), ["A", "B", "C"]);
});
test("missing delivery dates stay last in both sort directions", () => {
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { sort: "expectedDate:asc" })), ["C", "A", "B"]);
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders, { sort: "expectedDate:desc" })), ["A", "C", "B"]);
  assert.deepEqual(ids(filterAndSortPurchaseOrders(orders)), ["A", "B", "C"]);
});
test("column preferences discard unknown columns and always retain a visible column", () => {
  assert.deepEqual(purchaseOrderHiddenColumns(["vendor", "vendor", "obsolete"]), ["vendor"]);
  assert.deepEqual(purchaseOrderHiddenColumns(null), PURCHASE_ORDER_DEFAULT_HIDDEN);
  assert.deepEqual(purchaseOrderHiddenColumns(PURCHASE_ORDER_COLUMNS.map(([key]) => key)), PURCHASE_ORDER_DEFAULT_HIDDEN);
  assert.deepEqual(purchaseOrderHiddenColumns([]), []);
});
