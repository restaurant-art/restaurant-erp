import test from "node:test";
import assert from "node:assert/strict";
import { normalizeTableOrder, getTableLineKey, tableOrderTotals, tableOrderFingerprint, createTableKotBatch, cancelTableLine, cancelTableBill, tableLineBatchLabel } from "./table-order-lines.js";

const time = "2026-11-23T10:00:00.000Z";
const later = "2026-11-23T10:05:00.000Z";
const cancellation = { reason: "Customer changed their mind", cancelledAt: later, actor: "Waiter" };
const bill = (items, extra = {}) => ({ id: "BILL-1", orderNumber: "ORD-1", tableId: "T1", status: "Taking order", items, ...extra });
const tea = (extra = {}) => ({ id: "tea", name: "Tea", price: 10, qty: 1, ...extra });

test("legacy lines receive deterministic identities while product IDs, extras and notes are retained", () => {
  const original = bill([tea({ notes: "  No sugar  ", category: "Drinks" }), tea({ notes: "Extra milk" })], { customerNote: "Allergy note" });
  const normalized = normalizeTableOrder(original);
  assert.deepEqual(normalized.items.map(getTableLineKey), ["line-tea-0", "line-tea-1"]);
  assert.equal(normalized.items[0].id, "tea");
  assert.equal(normalized.items[0].notes, "No sugar");
  assert.equal(normalized.items[0].category, "Drinks");
  assert.equal(normalized.customerNote, "Allergy note");
  assert.deepEqual(normalizeTableOrder(normalized), normalized);
  assert.equal(original.items[0].lineId, undefined);
  assert.equal(normalizeTableOrder(bill([tea({ notes: "a".repeat(250) })])).items[0].notes.length, 240);
  assert.equal(getTableLineKey({ id: 0 }), "0");
  assert.deepEqual(normalizeTableOrder(null).items, []);
});

test("legacy sent credit is distributed across same-product lines without crediting every line", () => {
  const normalized = normalizeTableOrder(bill([tea({ qty: 2 }), tea({ qty: 3 })], { kotQuantities: { tea: 4 } }));
  assert.deepEqual(normalized.kotQuantities, { "line-tea-0": 2, "line-tea-1": 2 });
  const pending = createTableKotBatch(normalized, { id: "ADD-1", sentAt: time });
  assert.deepEqual(pending.kotItems.map((item) => [item.lineId, item.qty]), [["line-tea-1", 1]]);
  assert.equal(pending.batch.kind, "add-on");
});

test("mixed legacy and current credit cannot double-count previously sent quantities", () => {
  const normalized = normalizeTableOrder(bill([tea({ lineId: "first", qty: 2 }), tea({ lineId: "second", qty: 3 })], { kotQuantities: { tea: 4, first: 2 } }));
  assert.deepEqual(normalized.kotQuantities, { first: 2, second: 2 });
});

test("totals count quantities and round currency without changing the input lines", () => {
  assert.deepEqual(tableOrderTotals([tea({ price: 0.1, qty: 3 }), tea({ price: 1.25, qty: 2 })]), { itemCount: 5, subtotal: 2.8 });
});

test("fingerprints ignore transport stamps and recursively canonicalize material object keys", () => {
  const original = bill([tea({ lineId: "line", options: { milk: "oat", temperature: "hot" } })], { revision: 1, guestCount: 2, updatedAt: time, kotQuantities: { line: 1 } });
  const reordered = { ...original, revision: 9, updatedAt: later, publicUpdatedAt: later, expectedFingerprint: "ignored", kotPrintItems: [tea({ qty: 100 })], items: [{ ...original.items[0], options: { temperature: "hot", milk: "oat" } }] };
  assert.equal(tableOrderFingerprint(original), tableOrderFingerprint(reordered));
  assert.equal(tableOrderFingerprint(original), tableOrderFingerprint(normalizeTableOrder(original)));
});

test("equal-revision edits from independent devices still have different material fingerprints", () => {
  const deviceA = bill([tea({ lineId: "line", notes: "No sugar" })], { revision: 2, guestCount: 2 });
  const deviceB = { ...deviceA, items: [{ ...deviceA.items[0], notes: "Extra milk" }] };
  assert.equal(deviceA.revision, deviceB.revision);
  assert.notEqual(tableOrderFingerprint(deviceA), tableOrderFingerprint(deviceB));
  for (const change of [
    { status: "Ready for billing" }, { guestCount: 3 }, { customerNote: "Guest allergy" },
    { kotQuantities: { line: 1 } }, { cancellations: [{ id: "event", reason: "Guest request" }] },
    { kotBatches: [{ id: "batch", number: 1, items: deviceA.items }] },
  ]) assert.notEqual(tableOrderFingerprint(deviceA), tableOrderFingerprint({ ...deviceA, ...change }));
});

test("initial and additional KOTs use delta snapshots while retaining the original bill identity", () => {
  const original = normalizeTableOrder(bill([tea({ lineId: "plain", qty: 2, notes: "No sugar" })]));
  const first = createTableKotBatch(original, { id: "KOT-1", sentAt: time });
  assert.equal(first.order.id, original.id);
  assert.equal(first.order.orderNumber, original.orderNumber);
  assert.equal(first.batch.kind, "initial");
  assert.equal(first.batch.number, 1);
  assert.equal(first.order.kotIsAddon, false);
  assert.equal(createTableKotBatch(first.order, { id: "UNUSED", sentAt: later }), null);
  const expanded = { ...first.order, items: [{ ...first.order.items[0], qty: 3 }, tea({ lineId: "milk", qty: 2, notes: "Extra milk" })] };
  const second = createTableKotBatch(expanded, { id: "KOT-2", sentAt: later });
  assert.deepEqual(second.kotItems.map((item) => [item.lineId, item.qty, item.notes]), [["plain", 1, "No sugar"], ["milk", 2, "Extra milk"]]);
  assert.equal(second.order.id, "BILL-1");
  assert.equal(second.order.orderNumber, "ORD-1");
  assert.equal(second.order.kotIsAddon, true);
  assert.deepEqual(second.order.kotIds, ["KOT-1", "KOT-2"]);
  assert.equal(first.batch.items[0].qty, 2);
  assert.equal(second.batch.number, 2);
  assert.equal(createTableKotBatch(second.order, { id: "UNUSED", sentAt: later }), null);
});

test("batch labels refer to the first batch that included each stable line", () => {
  const first = createTableKotBatch(bill([tea({ lineId: "plain" })]), { id: "KOT-1", sentAt: time });
  const expanded = { ...first.order, items: [...first.order.items, tea({ lineId: "milk", notes: "Extra milk" })] };
  const second = createTableKotBatch(expanded, { id: "KOT-2", sentAt: later });
  const current = { ...second.order, items: [...second.order.items, tea({ lineId: "unsent", notes: "Cold" })] };
  assert.deepEqual(current.items.map((item) => tableLineBatchLabel(current, item)), ["Original order", "Add-on 1", "Not sent"]);
  const legacy = bill([tea()], { kotQuantities: { tea: 1 }, kotId: "OLD" });
  assert.equal(tableLineBatchLabel(legacy, legacy.items[0]), "Original order");
});

test("cancellation consumes unsent quantities first without telling the kitchen to cancel sent food", () => {
  const original = bill([tea({ lineId: "tea-line", qty: 5 })], { kotQuantities: { "tea-line": 3 } });
  const result = cancelTableLine(original, "tea-line", { ...cancellation, qty: 1 });
  assert.equal(result.order.items[0].qty, 4);
  assert.equal(result.order.kotQuantities["tea-line"], 3);
  assert.equal(result.cancelledItem.qty, 1);
  assert.equal(result.kitchenItem, null);
  assert.equal(result.order.cancellations[0].amount, 10);
  assert.equal(result.order.cancellations[0].actor, "Waiter");
  assert.equal(original.items[0].qty, 5);
});

test("cancelling beyond pending quantities adjusts only the genuinely cancelled kitchen quantity", () => {
  const original = bill([tea({ lineId: "tea-line", qty: 5, notes: "No sugar" })], { kotQuantities: { "tea-line": 3 }, status: "KOT sent" });
  const result = cancelTableLine(original, "tea-line", { ...cancellation, qty: 3 });
  assert.equal(result.order.items[0].qty, 2);
  assert.equal(result.order.kotQuantities["tea-line"], 2);
  assert.equal(result.kitchenItem.qty, 1);
  assert.equal(result.kitchenItem.notes, "No sugar");
  assert.equal(result.order.status, "KOT sent");
  assert.equal(result.order.subtotal, 20);
  assert.equal(createTableKotBatch(result.order, { id: "SHOULD-NOT-SEND", sentAt: later }), null);
});

test("removing one differently noted line leaves the other line and its kitchen baseline intact", () => {
  const original = bill([tea({ lineId: "plain", qty: 2 }), tea({ lineId: "milk", qty: 3, notes: "Extra milk" })], { kotQuantities: { plain: 2, milk: 3 } });
  const result = cancelTableLine(original, "plain", cancellation);
  assert.deepEqual(result.order.items.map(getTableLineKey), ["milk"]);
  assert.deepEqual(result.order.kotQuantities, { milk: 3 });
  assert.equal(result.kitchenItem.qty, 2);
  assert.equal(result.order.itemCount, 3);
});

test("cancelling the last item closes the bill and records the removed quantity and reason", () => {
  const result = cancelTableLine(bill([tea({ lineId: "only", qty: 2 })]), "only", cancellation);
  assert.equal(result.order.status, "Cancelled");
  assert.deepEqual(result.order.items, []);
  assert.equal(result.order.subtotal, 0);
  assert.equal(result.order.itemCount, 0);
  assert.equal(result.order.cancelReason, cancellation.reason);
  assert.equal(result.order.cancelledAt, later);
  assert.equal(result.order.cancellations[0].qty, 2);
  assert.equal(result.order.cancellations[0].createdAt, later);
});

test("cancellation events have distinct merge identities even for the same line and timestamp", () => {
  const original = bill([tea({ lineId: "tea-line", qty: 3 })]);
  const first = cancelTableLine(original, "tea-line", { ...cancellation, qty: 1 });
  const second = cancelTableLine(first.order, "tea-line", { ...cancellation, qty: 1 });
  const final = cancelTableBill(second.order, cancellation);
  const events = final.order.cancellations;
  assert.equal(new Set(events.map((entry) => entry.id)).size, 3);
  assert.ok(events.every((entry) => typeof entry.id === "string" && entry.id.length > 0));
  assert.equal(events[0].productId, "tea");
  assert.notEqual(events[0].id, events[0].productId);
  assert.equal(events[2].type, "order");
  const explicit = cancelTableLine(original, "tea-line", { ...cancellation, qty: 1, cancellationId: "event-from-caller" });
  assert.equal(explicit.order.cancellations[0].id, "event-from-caller");
});

test("full cancellation retains history and audits original totals while only cancelling sent kitchen quantities", () => {
  const original = bill([tea({ lineId: "sent", qty: 5, notes: "No sugar" }), tea({ lineId: "new", qty: 2 })], { kotQuantities: { sent: 3 }, kotId: "KOT-1", kotIds: ["KOT-1"], status: "Ready for billing" });
  const result = cancelTableBill(original, cancellation);
  assert.equal(result.order.id, original.id);
  assert.equal(result.order.orderNumber, original.orderNumber);
  assert.equal(result.order.status, "Cancelled");
  assert.deepEqual(result.order.items, []);
  assert.deepEqual(result.order.kotQuantities, {});
  assert.equal(result.order.cancelledItems.length, 2);
  assert.equal(result.order.cancellations[0].amount, 70);
  assert.equal(result.order.cancellations[0].qty, 7);
  assert.deepEqual(result.kitchenItems.map((item) => [item.lineId, item.qty, item.notes]), [["sent", 3, "No sugar"]]);
  assert.deepEqual(result.order.kotIds, ["KOT-1"]);
  assert.equal(original.items.length, 2);
});

test("paid and cancelled bills reject changes; billing-pending bills reject new KOTs", () => {
  for (const status of ["Paid", "Cancelled"]) {
    const closed = bill([tea({ lineId: "line" })], { status });
    assert.throws(() => createTableKotBatch(closed, { id: "NEW", sentAt: time }), /closed/);
    assert.throws(() => cancelTableLine(closed, "line", cancellation), /closed/);
    assert.throws(() => cancelTableBill(closed, cancellation), /closed/);
  }
  assert.throws(() => createTableKotBatch(bill([tea()], { status: "Ready for billing" }), { id: "NEW", sentAt: time }), /closed/);
});

test("cancellations reject invalid quantities, unknown lines, missing times and inadequate reasons", () => {
  const original = bill([tea({ lineId: "line", qty: 3 })]);
  for (const qty of [0, -1, 4, 1.5, "2", NaN]) assert.throws(() => cancelTableLine(original, "line", { ...cancellation, qty }), /quantity/);
  assert.throws(() => cancelTableLine(original, "missing", cancellation), /not found/);
  assert.throws(() => cancelTableLine(original, "line", { ...cancellation, reason: " no " }), /reason/);
  assert.throws(() => cancelTableBill(original, { ...cancellation, reason: "a".repeat(181) }), /reason/);
  assert.throws(() => cancelTableBill(original, { ...cancellation, cancelledAt: "" }), /time/);
});
