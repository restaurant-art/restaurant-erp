import test from "node:test";
import assert from "node:assert/strict";
import { createTableKotBatch, cancelTableLine, cancelTableBill, buildTableCancellationKot } from "./table-order-lines.js";
import { buildKotPrintHtml, kotPrintTitle } from "./kot-printing.js";

const original = { id: "bill-1", orderNumber: "ORD-100", tableName: "T2", waiterName: "Waiter", items: [
  { id: "tea", lineId: "tea", name: "Tea", notes: "Less sugar", qty: 5, price: 20 },
  { id: "coffee", lineId: "coffee", name: "Coffee", qty: 1, price: 30 },
] };
const sent = createTableKotBatch(original, { id: "KOT-1", sentAt: "2026-11-24T05:00:00Z" }).order;
const cancellation = { reason: "Customer request", cancelledAt: "2026-11-24T05:05:00Z", actor: "Staff" };

test("a cancellation print snapshot survives reload and later changes without printing the remaining bill", () => {
  const first = cancelTableLine(sent, "tea", { ...cancellation, qty: 1 }).order;
  const later = cancelTableLine(first, "tea", { ...cancellation, qty: 2 }).order;
  const restored = JSON.parse(JSON.stringify(later));
  const ticket = buildTableCancellationKot(restored, restored.cancellations[0]);
  assert.equal(ticket.orderNumber, "ORD-100");
  assert.equal(ticket.kotIsAddon, false);
  assert.deepEqual(ticket.kotPrintItems.map(({ name, qty, notes }) => ({ name, qty, notes })), [{ name: "Tea", qty: 1, notes: "Less sugar" }]);
  const html = buildKotPrintHtml({ order: ticket, paper: "80mm", printerName: "Kitchen" });
  assert.match(html, /CANCELLATION KOT/);
  assert.match(html, /<strong>ORD-100<\/strong>/);
  assert.match(html, /CANCEL 1 ×/);
  assert.match(html, /Less sugar/);
  assert.match(html, /Reason: Customer request/);
  assert.match(html, /Cancelled by: Staff/);
  assert.doesNotMatch(html, /Coffee|CANCEL 2|CANCEL 4/);
  assert.match(buildKotPrintHtml({ order: { ...ticket, kotIsReprint: true } }), /REPRINT · CANCELLATION KOT/);
});

test("full-bill notices list only quantities previously sent to the kitchen", () => {
  const updated = { ...sent, items: [...sent.items, { id: "new", lineId: "new", name: "Unsent item", qty: 2 }] };
  const cancelled = cancelTableBill(updated, cancellation).order;
  const ticket = buildTableCancellationKot(cancelled, cancelled.cancellations[0]);
  assert.equal(kotPrintTitle(ticket), "FULL BILL CANCELLATION KOT");
  assert.deepEqual(ticket.kotPrintItems.map(({ name, qty }) => ({ name, qty })), [{ name: "Tea", qty: 5 }, { name: "Coffee", qty: 1 }]);
  assert.doesNotMatch(buildKotPrintHtml({ order: ticket, paper: "58mm" }), /Unsent item/);
  const unsent = cancelTableBill(original, cancellation).order;
  assert.equal(buildTableCancellationKot(unsent, unsent.cancellations[0]), null);
});

test("partial cancellations beyond unsent additions print only the sent portion", () => {
  const expanded = { ...sent, items: [{ ...sent.items[0], qty: 7 }, sent.items[1]] };
  const unsentOnly = cancelTableLine(expanded, "tea", { ...cancellation, qty: 1 }).order;
  assert.equal(buildTableCancellationKot(unsentOnly, unsentOnly.cancellations[0]), null);
  const mixed = cancelTableLine(expanded, "tea", { ...cancellation, qty: 3 }).order;
  assert.equal(buildTableCancellationKot(mixed, mixed.cancellations[0]).kotPrintItems[0].qty, 1);
});

test("print markup escapes order IDs, reasons and kitchen notes", () => {
  const cancelled = cancelTableLine(sent, "tea", { ...cancellation, reason: '<img src=x onerror="alert(1)">', qty: 1 }).order;
  const ticket = buildTableCancellationKot(cancelled, cancelled.cancellations[0]);
  ticket.orderNumber = '<script>alert("bill")</script>';
  ticket.kotPrintItems[0].notes = "<b>No sugar & milk</b>";
  const html = buildKotPrintHtml({ order: ticket });
  assert.doesNotMatch(html, /<script>|<img|<b>No sugar/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;b&gt;No sugar &amp; milk&lt;\/b&gt;/);
});

test("regular, add-on and printer-test KOTs keep their own labels and item snapshots", () => {
  const ordinary = buildKotPrintHtml({ order: sent });
  assert.match(ordinary, /KITCHEN ORDER TICKET/);
  assert.match(ordinary, /<strong>KOT-1<\/strong>/);
  assert.doesNotMatch(ordinary, /STOP PREPARATION|CANCEL /);
  const addon = { ...sent, kotIsAddon: true, kotBatchNumber: 2, kotPrintItems: [sent.items[1]] };
  const html = buildKotPrintHtml({ order: addon });
  assert.match(html, /ADD-ON 1/);
  assert.match(html, /Coffee/);
  assert.doesNotMatch(html, /> Tea/);
  assert.match(buildKotPrintHtml({ isTest: true, order: { kotIsCancellation: true } }), /QZ TRAY TEST PRINT.*TEST-KOT.*Printer test/);
});
