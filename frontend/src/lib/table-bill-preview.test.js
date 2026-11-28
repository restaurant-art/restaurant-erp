import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { transformWithEsbuild } from "vite";
import { buildTableBillPreview, openBillsForTable } from "./table-bill-preview.js";
import { billingPrintOptions } from "./billing-printer.js";
import { cancelTableLine } from "./table-order-lines.js";

const order = (id = "ORD-1", extra = {}) => ({ id, orderNumber: id, storeId: "store", tableId: "T1", tableName: "T1", status: "KOT sent", createdAt: "2026-11-24T06:00:00Z", waiterName: "Waiter", guestCount: 2,
  items: [{ id: "tea", lineId: "tea-1", name: "Tea", qty: 3, price: 21, tax: 5, notes: "Less sugar" }], ...extra });

test("table bill keeps saved identifiers, notes and inclusive totals after a partial cancellation", () => {
  const { order: cancelled } = cancelTableLine(order(), "tea-1", { qty: 1, reason: "Customer request", cancelledAt: "2026-11-24T06:01:00Z" });
  const snapshot = JSON.stringify(cancelled);
  const preview = buildTableBillPreview(cancelled);
  assert.equal(preview.orderNumber, "ORD-1");
  assert.equal(preview.tableName, "T1");
  assert.equal(preview.payment, "Pending");
  assert.equal(preview.itemCount, 2);
  assert.equal(preview.items[0].notes, "Less sugar");
  assert.equal(preview.total, 42);
  assert.equal(preview.tax, 2);
  assert.equal(preview.taxInclusive, true);
  assert.equal(JSON.stringify(cancelled), snapshot);
});

test("bill picker isolates the store and table and excludes paid and cancelled orders", () => {
  const records = [order(), order("second"), order("other table", { tableId: "T2" }), order("other store", { storeId: "elsewhere" }), order("paid", { status: "Paid" }), order("void", { status: "Cancelled" })];
  assert.deepEqual(openBillsForTable(records, "T1", "store").map((bill) => bill.id), ["ORD-1", "second"]);
  assert.equal(buildTableBillPreview(records[4]), null);
  assert.equal(buildTableBillPreview(records[5]), null);
  const preview = buildTableBillPreview(order("stale totals", { subtotal: 999, total: 999, discount: 999, payment: "Cash", walletRedemption: 999 }));
  assert.equal(preview.total, 63);
  assert.equal(preview.discount, 0);
  assert.equal(preview.walletRedemption, undefined);
});

const source = readFileSync(new URL("./table-bill-dialog.jsx", import.meta.url), "utf8");
const { code } = await transformWithEsbuild(source, "table-bill-dialog.jsx", { loader: "jsx", jsx: "transform", format: "cjs" });
const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: "fragment" };
const nodes = (tree) => !tree || typeof tree !== "object" ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.children)];
function dialogHarness({ orders = [order()], android = false, canSettle = true, printer = { enabled: true, name: "Receipt printer", type: "QZ Tray", paper: "80mm" }, printReceipt = async () => {}, session = new Map() } = {}) {
  const hooks = [], effects = [], events = new Map(), classes = new Set(), requests = [], notices = [], printedBills = [];
  let cursor = 0, systemPrints = 0, closed = false, dirty = false, renderedBill;
  const useState = (initial) => {
    const index = cursor++;
    if (!(index in hooks)) hooks[index] = typeof initial === "function" ? initial() : initial;
    return [hooks[index], (value) => { const next = typeof value === "function" ? value(hooks[index]) : value; if (!Object.is(next, hooks[index])) dirty = true; hooks[index] = next; }];
  };
  const useEffect = (effect, dependencies) => {
    const index = cursor++, previous = hooks[index];
    if (!previous || dependencies.some((value, index) => !Object.is(value, previous.dependencies[index]))) {
      const record = { dependencies, cleanup: previous?.cleanup };
      hooks[index] = record;
      effects.push(() => { record.cleanup?.(); record.cleanup = effect(); });
    }
  };
  const context = vm.createContext({ module: { exports: {} }, console,
    document: { body: { classList: { add: (key) => classes.add(key), remove: (key) => classes.delete(key) } } },
    window: { sessionStorage: { getItem: (key) => session.get(key), setItem: (key, value) => session.set(key, value) }, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {}, addEventListener: (key, fn) => events.set(key, fn), removeEventListener: (key) => events.delete(key), print: () => { systemPrints++; } },
    require: (name) => name === "react" ? { ...React, useState, useId: () => useState(() => `id-${cursor}`)[0], useRef: (value) => useState(() => ({ current: value }))[0], useEffect }
      : name === "lucide-react" ? { Printer: "printer", ReceiptText: "receipt", X: "close" }
      : name.endsWith("billing-printer.js") ? { billingPrintOptions }
      : name.endsWith("rawbt-print-dialog.jsx") ? { isAndroidPrintingDevice: () => android, RawBtPrintDialog: "rawbt" }
      : name.endsWith("table-bill-preview.js") ? { buildTableBillPreview } : {},
  });
  vm.runInContext(code, context);
  const render = () => context.module.exports.TableBillDialog({ table: { id: "T1", name: "T1", floor: "Main" }, orders,
    billTemplate: { printerSize: "80mm", showOrderInfo: false, billTitle: "TAX INVOICE" }, billingPrinter: printer,
    renderCheckout: canSettle ? (request) => ({ type: "checkout", props: request, children: [] }) : undefined,
    renderReceipt: (bill, template) => { renderedBill = bill; return { type: "receipt-preview", props: { bill, template }, children: [] }; },
    printReceipt: async (request) => { requests.push(request); printedBills.push(renderedBill); return printReceipt(request); }, notify: (message) => notices.push(message), onClose: () => { closed = true; } });
  const ui = () => { let tree; do { dirty = false; cursor = 0; tree = render(); effects.splice(0).forEach((effect) => effect()); } while (dirty); return tree; };
  ui();
  return { ui, requests, printedBills, notices, classes, events, get closed() { return closed; }, get systemPrints() { return systemPrints; },
    flush: async () => { ui(); await new Promise(setImmediate); return ui(); },
    checkout: () => { nodes(ui()).find((node) => node.props.className === "table-bill-settle-button").props.onClick(); return nodes(ui()).find((node) => node.type === "checkout").props; },
    print: () => nodes(ui()).find((node) => node.props.className?.split(" ").includes("table-bill-print-button"))?.props.onClick(),
    preview: () => nodes(ui()).find((node) => node.type === "receipt-preview")?.props,
  };
}

test("popup switches complete bills and sends only its receipt selector to the billing printer", async () => {
  let finish;
  const records = [order(), order("ORD-2", { items: [{ name: "Coffee", qty: 1, price: 50, tax: 0 }] })];
  const ui = dialogHarness({ orders: records, printReceipt: () => new Promise((resolve) => { finish = resolve; }) });
  nodes(ui.ui()).find((node) => node.type === "select").props.onChange({ target: { value: "ORD-2" } });
  assert.equal(ui.preview().bill.orderNumber, "ORD-2");
  assert.equal(ui.preview().bill.total, 50);
  assert.equal(ui.preview().template.showOrderInfo, true);
  assert.match(ui.preview().template.billTitle, /PAYMENT PENDING/);
  const job = ui.print();
  await ui.print();
  assert.equal(ui.requests.length, 1, "Double click must not duplicate a job");
  assert.equal(ui.requests[0].printerName, "Receipt printer");
  assert.equal(ui.requests[0].selector, ".table-bill-print-receipt");
  finish(); await job;
  assert.equal(records[1].status, "KOT sent");
  records.splice(1, 1);
  assert.equal(ui.preview().bill.orderNumber, "ORD-1", "A remotely closed bill cannot remain selected");
});

test("Android handoff keeps paper width and auto-cut and system print is isolated", async () => {
  const ui = dialogHarness({ android: true, printer: { enabled: true, name: "Essae", type: "Android / RawBT", paper: "58mm", copies: 2, autoCut: true } });
  await ui.print();
  const mobile = nodes(ui.ui()).find((node) => node.type === "rawbt");
  assert.equal(mobile.props.request.paper, "58mm");
  assert.equal(mobile.props.request.autoCut, true);
  assert.equal(mobile.props.request.copies, 2);
  assert.equal(ui.requests.length, 0);
  mobile.props.onSystemPrint();
  assert.equal(ui.systemPrints, 1);
  assert.ok(ui.classes.has("printing-table-bill"));
  ui.events.get("afterprint")();
  assert.ok(!ui.classes.has("printing-table-bill"));
});

test("empty tables cannot print and a failed printer leaves a recoverable preview", async () => {
  const empty = dialogHarness({ orders: [] });
  assert.equal(empty.preview(), undefined);
  assert.ok(!nodes(empty.ui()).some((node) => node.props.className?.split(" ").includes("table-bill-print-button")));
  const ui = dialogHarness({ printReceipt: async () => { throw new Error("Printer offline"); } });
  await ui.print();
  assert.ok(nodes(ui.ui()).some((node) => node.props.role === "alert"));
  assert.equal(ui.systemPrints, 0, "A failed job must not silently create a second print");
  assert.equal(ui.preview().bill.payment, "Pending");
  assert.equal(nodes(ui.ui()).find((node) => node.props.className?.split(" ").includes("table-bill-print-button")).props.disabled, false);
});

test("settlement opens the selected order and keeps its paid receipt available after it leaves the open bill list", async () => {
  const records = [order(), order("ORD-2")];
  const ui = dialogHarness({ orders: records });
  nodes(ui.ui()).find((node) => node.type === "select").props.onChange({ target: { value: "ORD-2" } });
  nodes(ui.ui()).find((node) => node.props.className === "table-bill-settle-button").props.onClick();
  let checkout = nodes(ui.ui()).find((node) => node.type === "checkout");
  assert.equal(checkout.props.order.id, "ORD-2");
  assert.notEqual(checkout.props.order, records[1], "Checkout keeps a reviewed snapshot");
  checkout.props.onClose();
  assert.equal(ui.preview().bill.payment, "Pending");
  assert.equal(records[1].status, "KOT sent");
  nodes(ui.ui()).find((node) => node.props.className === "table-bill-settle-button").props.onClick();
  checkout = nodes(ui.ui()).find((node) => node.type === "checkout");
  const paid = { ...buildTableBillPreview(records[1]), id: "BILL-2", tableOrderId: "ORD-2", payment: "Cash", total: 63, completedAt: new Date().toISOString() };
  records.pop();
  checkout.props.onComplete(paid);
  assert.equal(ui.preview().bill.id, "BILL-2");
  assert.equal(ui.preview().template.billTitle, "TAX INVOICE");
  assert.ok(!nodes(ui.ui()).some((node) => node.props.className === "table-bill-settle-button"));
  await ui.flush();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.printedBills[0].id, "BILL-2", "Auto-print must capture the paid receipt after the DOM update");
  assert.equal(ui.printedBills[0].payment, "Cash");
  assert.equal(ui.requests[0].autoCut, true);
  nodes(ui.ui()).find((node) => node.props.className === "table-bill-other").props.onClick();
  assert.equal(ui.preview().bill.orderNumber, "ORD-1");
  const restricted = dialogHarness({ canSettle: false });
  assert.equal(nodes(restricted.ui()).find((node) => node.props.className === "table-bill-settle-button").props.disabled, true);
});

test("settlement auto-print survives rerenders and recovery without duplicates; explicit reprint is allowed", async () => {
  const session = new Map();
  const ui = dialogHarness({ session });
  const checkout = ui.checkout();
  const paid = { ...buildTableBillPreview(order()), id: "receipt-1", tableOrderId: "ORD-1", payment: "UPI" };
  assert.equal(ui.requests.length, 0, "Opening payment must not print");
  checkout.onComplete(paid);
  await ui.flush();
  checkout.onComplete({ ...paid });
  await ui.flush();
  assert.equal(ui.requests.length, 1);
  await ui.print();
  assert.equal(ui.requests.length, 2, "Only an explicit reprint may send the same paid bill again");
  const resumed = dialogHarness({ session });
  resumed.checkout().onComplete(paid);
  await resumed.flush();
  assert.equal(resumed.requests.length, 0, "Recovering a completed checkout must not replay its print job");
});

test("each bill at the same table prints its own paid receipt exactly once", async () => {
  const records = [order(), order("ORD-2")], ui = dialogHarness({ orders: records });
  const first = ui.checkout();
  first.onComplete({ ...buildTableBillPreview(records.shift()), id: "receipt-1", tableOrderId: "ORD-1", payment: "Cash" });
  await ui.flush();
  nodes(ui.ui()).find((node) => node.props.className === "table-bill-other").props.onClick();
  ui.checkout().onComplete({ ...buildTableBillPreview(records[0]), id: "receipt-2", tableOrderId: "ORD-2", payment: "Card" });
  records.pop();
  await ui.flush();
  assert.deepEqual(ui.printedBills.map((bill) => [bill.orderNumber, bill.payment]), [["ORD-1", "Cash"], ["ORD-2", "Card"]]);
});

test("printer failure keeps the bill paid and offers a print retry without re-entering payment", async () => {
  const ui = dialogHarness({ printReceipt: async () => { throw new Error("Printer offline"); } });
  const paid = { ...buildTableBillPreview(order()), id: "receipt-failure", tableOrderId: "ORD-1", payment: "Split" };
  const checkout = ui.checkout();
  checkout.onComplete(paid);
  await ui.flush();
  checkout.onComplete({ ...paid });
  await ui.flush();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.preview().bill.payment, "Split");
  assert.ok(nodes(ui.ui()).some((node) => node.props.role === "alert"));
  assert.ok(!nodes(ui.ui()).some((node) => node.props.className === "table-bill-settle-button"));
  assert.equal(ui.systemPrints, 0);
  await ui.print();
  assert.equal(ui.requests.length, 2);
});

test("Android settlement prepares one paid RawBT receipt with the cut preference and no desktop job", async () => {
  const ui = dialogHarness({ android: true, printer: { enabled: true, name: "Essae", type: "Android / RawBT", paper: "80mm", autoCut: true } });
  ui.checkout().onComplete({ ...buildTableBillPreview(order()), id: "receipt-mobile", payment: "Cash" });
  await ui.flush();
  const mobile = nodes(ui.ui()).find((node) => node.type === "rawbt");
  assert.equal(mobile.props.request.autoCut, true);
  assert.equal(mobile.props.request.paymentRecorded, true);
  assert.equal(mobile.props.request.selector, ".table-bill-print-receipt");
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.systemPrints, 0);
  mobile.props.onClose();
  await ui.flush();
  assert.ok(!nodes(ui.ui()).some((node) => node.type === "rawbt"), "Dismissing RawBT must not start another handoff");
});

test("cancelled checkout never prints; an unconfigured desktop opens system printing once after settlement", async () => {
  const ui = dialogHarness({ printer: { enabled: false } });
  ui.checkout().onClose();
  await ui.flush();
  assert.equal(ui.systemPrints, 0);
  const paid = { ...buildTableBillPreview(order()), id: "receipt-fallback", payment: "Cash" };
  ui.checkout().onComplete(paid);
  await ui.flush();
  assert.equal(ui.systemPrints, 1);
  ui.events.get("afterprint")();
  await ui.flush();
  assert.equal(ui.systemPrints, 1);
});
