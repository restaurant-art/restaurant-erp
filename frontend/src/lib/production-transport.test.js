import { checkoutStockLocationName } from "./production-transport.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createProductionTransport, orderStockLines, stockLineKey, fulfillmentTargets, tableStockItems } from "./production-transport.js";
import { createTableKotBatch, cancelTableLine } from "./table-order-lines.js";

function memory() {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
}

test("noted table lines share stock quantities without losing their separate KOT identities", () => {
  const items = [{ id: "tea", lineId: "one", name: "Tea", qty: 2, notes: "No sugar", price: 10 }, { id: "tea", lineId: "two", name: "Tea", qty: 1, notes: "Less milk", price: 10 }];
  const sent = createTableKotBatch({ id: "table", items }, { id: "kot", sentAt: "2026-11-24T05:00:00Z" });
  assert.equal(sent.kotItems.length, 2);
  assert.deepEqual(orderStockLines(items).map((line) => [line.key, line.quantity]), [["tea::tea", "3"]]);
  const cancelled = cancelTableLine(sent.order, "one", { qty: 1, reason: "Customer request", cancelledAt: "2026-11-24T05:01:00Z" }).order;
  const stock = tableStockItems(cancelled);
  assert.equal(stock[0].qty, 3, "Confirmed gross quantity includes the cancelled portion");
  assert.equal(stock[0].price, 10);
  assert.deepEqual(fulfillmentTargets(stock, [{ key: "tea::tea", quantity: "3", cancelled: "1" }]), { "tea::tea": "2" });
  cancelled.items.push({ ...items[0], lineId: "extra", qty: 1 });
  assert.equal(tableStockItems(cancelled)[0].qty, 4, "An add-on does not resurrect the cancelled portion");
});

test("lost fulfillment response survives reload and retries the exact same envelope once", async () => {
  const storage = memory(); const posted = new Map(); let effects = 0; let lose = true;
  const send = async (store, command, data, key) => {
    if (!posted.has(key)) { effects++; posted.set(key, { key, data, command }); }
    if (lose) { lose = false; throw new Error("Response lost"); }
    return posted.get(key);
  };
  const a = createProductionTransport({ storage, send, newKey: () => "stable-key" });
  const data = { reference: "order", targets: { full: "10", half: "8", extra: "4" } };
  await assert.rejects(a.execute("A", "fulfill", data, "serve:ticket"));
  const b = createProductionTransport({ storage, send });
  const result = await b.resume("A", "serve:ticket");
  assert.equal(result.key, "stable-key");
  assert.deepEqual(result.data, data);
  assert.equal(effects, 1);
  assert.equal(b.pending("A", "serve:ticket"), null);
});

test("concurrent clicks share one operation and changed content cannot reuse a pending request", async () => {
  const storage = memory(); let calls = 0; let finish;
  const send = () => { calls++; return new Promise((resolve) => { finish = resolve; }); };
  const client = createProductionTransport({ storage, send });
  const a = client.execute("A", "usage", { quantity: "150" }, "waste-1");
  const b = client.execute("A", "usage", { quantity: "150" }, "waste-1");
  await assert.rejects(client.execute("A", "usage", { quantity: "200" }, "waste-1"), /unacknowledged/);
  assert.equal(calls, 1);
  finish({ ok: true });
  assert.deepEqual(await a, await b);
});

test("definitive validation failures allow correction while transport failures keep the request", async () => {
  const client = createProductionTransport({ storage: memory(), send: async () => { const e = new Error("Shortage"); e.status = 400; throw e; } });
  await assert.rejects(client.execute("A", "confirm", { quantity: 2 }, "order"));
  assert.equal(client.pending("A", "order"), null);
});

test("order-line mappings retain independent variants, zero prices and revision identity", () => {
  const items = [{ id: "full", name: "Full biriyani", qty: 10, price: 180 }, { id: "half", name: "Half biriyani", qty: 8, price: 140 }, { id: "extra", name: "Extra rice", qty: 4, price: 0 }];
  const lines = orderStockLines(items, [{ key: stockLineKey(items[1]), revision: 3 }]);
  assert.deepEqual(lines.map((r) => [r.menu_key, r.quantity]), [["full", "10"], ["half", "8"], ["extra", "4"]]);
  assert.equal(lines[1].expected_revision, 3);
  assert.equal(lines[2].unit_price, "0");
  assert.equal(lines[1].quantity, "8");
  assert.equal(stockLineKey({ id: "other", name: "renamed", stockLineKey: "saved-line" }), "saved-line");
});

test("an older KOT cannot serve a subsequently cancelled quantity", () => {
  const items = [{ id: "full", name: "Full", qty: 10 }, { id: "extra", name: "Extra", qty: 4 }];
  const targets = fulfillmentTargets(items, [
    { key: stockLineKey(items[0]), quantity: "10", cancelled: "8", fulfilled: "2" },
    { key: stockLineKey(items[1]), quantity: "4", cancelled: "0", fulfilled: "0" },
  ]);
  assert.deepEqual(Object.values(targets), ["2", "4"]);
  assert.throws(() => fulfillmentTargets(items, []), /unconfirmed/);
});

test("mixed supermarket bills use master stock for packets and serving recipes for menu items", () => {
  const lines = orderStockLines([
    { id: "chilli::unit::box", productMasterId: "chilli", productMasterItem: true, name: "Chilli box", qty: 1, salesUnit: "box", price: 250, tax: 5 },
    { id: "water", productMasterItem: true, name: "Water", qty: 2, unit: "bottle", price: 20 },
    { id: "tea", name: "Tea", qty: 1, price: 10 },
  ], [], true);
  assert.equal(lines[0].product_id, "chilli");
  assert.equal(lines[0].sales_unit, "box");
  assert.equal(lines[1].product_id, "water");
  assert.equal(lines[2].menu_key, "tea");
  assert.equal("product_id" in lines[2], false);
  assert.equal("sales_unit" in lines[2], false);
});


test("restaurant POS imported products use product stock, not serving recipes", () => {
  const item = { id: "INV-IMPORT-test", productMasterItem: true, name: "Rice", qty: 1, unit: "piece", price: 129 };
  const lines = orderStockLines([item]);
  assert.equal(lines[0].product_id, item.id);
  assert.equal(lines[0].sales_unit, "piece");
  assert.equal(checkoutStockLocationName({ salesChannel: "Restaurant POS", items: [item] }), "Main store");
  const mixed = orderStockLines([item, { id: "tea", name: "Tea", qty: 1 }]);
  assert.equal(mixed[0].product_id, item.id);
  assert.equal("product_id" in mixed[1], false);
  assert.equal(checkoutStockLocationName({ items: [{ id: "tea", qty: 1 }] }), "Kitchen");
});

test("production menu identity overrides stale Product Master flags in saved carts", () => {
 const item={id:'product',productMasterId:'product',productMasterItem:true,productionMenuKey:'meal',qty:1,name:'Meal'};
 const line=orderStockLines([item],[],true)[0];
 assert.equal(line.menu_key,'meal');
 assert.equal('product_id' in line,false);
 assert.equal(checkoutStockLocationName({salesChannel:'Restaurant POS',items:[item]}),'Kitchen');
});
