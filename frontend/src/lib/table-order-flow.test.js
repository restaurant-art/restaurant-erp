import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";
import * as lines from "./table-order-lines.js";
import * as production from "./production-transport.js";
import { filterSellableMenuItems } from "./product-availability.js";

const source = readFileSync(new URL("../main.jsx", import.meta.url), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const table = { id: "T1", name: "T1", floor: "Main", seats: 4, status: "Occupied" };
const tea = (extra = {}) => ({ id: "tea", lineId: "tea-original", name: "Tea", price: 10, qty: 3, notes: "No sugar", ...extra });
const bill = (items = [tea()], extra = {}) => ({ id: "TABLE-BILL-1", orderNumber: "ORD-100", storeId: "STORE-1", tableId: "T1", tableName: "T1", floor: "Main", waiterName: "Waiter", guestCount: 2, status: "Taking order", revision: 0, items, ...lines.tableOrderTotals(items), ...extra });

function functionSource(scope, name) {
  const match = new RegExp(`^  (?:async )?function ${name}\\(`, "m").exec(scope);
  assert.ok(match, `Missing actual handler ${name}`);
  return scope.slice(match.index, scope.indexOf("\n  }", match.index) + 4);
}

function appHarness(orders = [], initialKitchen = [], overrides = {}) {
  let kitchen = initialKitchen;
  let ledger = [];
  let uuid = 0;
  const writes = new Map();
  const notices = [];
  const context = vm.createContext({
    ...lines, ...production,
    confirmKitchenOrder: async () => null, serveKitchenOrder: async () => null, cancelKitchenOrder: async () => null,
    tableOrdersRef: { current: orders.map(lines.normalizeTableOrder) },
    publicOrderSavesRef: { current: new Set() },
    tableOrdersChannelRef: { current: { postMessage: () => {} } },
    activeStore: { id: "STORE-1", name: "Shop", branch: "Main" },
    currentUser: { id: "waiter", name: "Waiter" }, currentShift: { id: "shift" },
    cloudConfigured: false,
    cloudApiRequest: () => assert.fail("Unexpected cloud request"),
    cloudApiList: () => assert.fail("Unexpected cloud list request"),
    localStorage: { setItem: (key, value) => writes.set(key, value) },
    loadStoredArray: (key) => writes.has(key) ? JSON.parse(writes.get(key)) : key.startsWith("vestora-tables-") ? [table] : [],
    window: { dispatchEvent: () => {} },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    syncLocalStateKeyToCloud: async () => {},
    setTableOrders: (update) => { context.tableOrdersRef.current = typeof update === "function" ? update(context.tableOrdersRef.current) : update; },
    setKdsOrders: (update) => { kitchen = typeof update === "function" ? update(kitchen) : update; },
    setVoidLedger: (update) => { ledger = update(ledger); },
    kotPrinter: { enabled: false },
    crypto: { randomUUID: () => `${String(++uuid).padStart(8, "0")}-0000-0000-0000-000000000000` },
    notify: (message) => notices.push(message),
    ...overrides,
  });
  const appScope = source.slice(source.indexOf("function AuthenticatedApp("), source.indexOf("function CustomerTableOrdering("));
  ["assertTableOrderCurrent", "saveTableOrder", "sendTableKot", "reconcileTableAvailability", "recordTableCancellation", "cancelTableOrder", "cancelTableOrderItem"].forEach((name) => vm.runInContext(functionSource(appScope, name), context));
  const pollStart = appScope.indexOf("const refreshPublicOrders = async () => {");
  const pollEnd = appScope.indexOf("\n    refreshPublicOrders();", pollStart);
  assert.ok(pollStart >= 0 && pollEnd > pollStart, "The actual QR poll is available for regression testing");
  vm.runInContext(`let cancelled = false;\nlet refreshing = false;\n${appScope.slice(pollStart, pollEnd)}\nglobalThis.refreshPublicOrders = refreshPublicOrders;`, context);
  return { context, writes, notices, get orders() { return context.tableOrdersRef.current; }, get kitchen() { return kitchen; }, get ledger() { return ledger; } };
}

function publicRow(order, overrides = {}) {
  return {
    id: order.id, order_number: order.orderNumber, store_id: order.storeId,
    table_id: order.tableId, table_name: order.tableName, floor: order.floor,
    guest_count: order.guestCount, customer_name: "Guest", customer_note: order.customerNote || "",
    items: plain(order.items), item_count: order.itemCount, subtotal: order.subtotal,
    status: order.status, created_at: "2026-11-23T09:00:00.000Z",
    updated_at: order.publicUpdatedAt || "2026-11-23T09:00:00.000Z",
    ...overrides,
  };
}

const tablesSource = source.slice(source.indexOf("function Tables("), source.indexOf("\nfunction InventoryCategorySetup("));
const customerSource = source.slice(source.indexOf("function CustomerTableOrdering("), source.indexOf("\nfunction SubscriptionExpiredScreen("));
const [{ code: tablesCode }, { code: customerCode }] = await Promise.all([
  transformWithEsbuild(tablesSource, "table-order-flow-tables.jsx", { loader: "jsx", jsx: "transform" }),
  transformWithEsbuild(customerSource, "table-order-flow-customer.jsx", { loader: "jsx", jsx: "transform" }),
]);

const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: "fragment" };
const nodes = (tree) => !tree || typeof tree !== "object" ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.children)];
const text = (tree) => typeof tree === "string" || typeof tree === "number" ? String(tree) : Array.isArray(tree) ? tree.map(text).join("") : tree?.children ? text(tree.children) : "";
const hasClass = (node, className) => String(node.props?.className || "").split(/\s+/).includes(className);

function componentHarness(componentSource, code, name, { initial = {}, seeds = {}, globals = {} } = {}) {
  const hooks = [];
  let cursor = 0;
  let uuid = 100;
  const useState = (value) => {
    const index = cursor++;
    if (!(index in hooks)) hooks[index] = Object.hasOwn(initial, index) ? initial[index] : typeof value === "function" ? value() : value;
    return [hooks[index], (update) => { hooks[index] = typeof update === "function" ? update(hooks[index]) : update; }];
  };
  const components = Object.fromEntries([...componentSource.matchAll(/<([A-Z][A-Za-z0-9]*)/g)].map((match) => [match[1], () => null]));
  const context = vm.createContext({
    ...components, ...lines, filterSellableMenuItems, React, useState,
    useRef: (value) => useState(() => ({ current: value }))[0],
    useEffect: () => {},
    useBusinessState: (key, initialize) => useState(() => Object.hasOwn(seeds, key) ? seeds[key] : initialize()),
    loadStoredArray: (key) => seeds[key] || [], floorOptions: ["Main"], tableStatuses: ["Available", "Occupied"],
    buildProductSearchCatalog: () => [], filterPosCatalog: (catalog) => catalog,
    itemPluLabel: (item) => item.plu || "", formatPosSearchPrice: (value) => `Rs ${Number(value).toFixed(2)}`,
    formatMoney: (value) => `Rs ${Number(value).toFixed(2)}`, getMenuItemPhoto: () => "",
    crypto: { randomUUID: () => `line-${++uuid}` },
    URLSearchParams,
    window: { location: { search: "?order=1&store=STORE-1&table=T1" }, setTimeout: (callback) => callback(), print: () => {} },
    ...globals,
  });
  vm.runInContext(code, context);
  return {
    context,
    render(props) { cursor = 0; return context[name](props); },
  };
}

function tablesHarness(app) {
  const printed = [];
  const harness = componentHarness(tablesSource, tablesCode, "Tables", {
    seeds: { "vestora-floors-STORE-1": ["Main"], "vestora-tables-STORE-1": [table], "vestora-inventory-STORE-1": [] },
    globals: { printKotWithQz: async (options) => printed.push(options) },
  });
  const render = () => harness.render({
    storeId: "STORE-1", items: [tea({ lineId: undefined, notes: "" })], currentUser: { name: "Waiter" },
    notify: (message) => app.notices.push(message), canManageAll: false, tableOrders: app.orders,
    onSaveOrder: app.context.saveTableOrder, onSendKot: app.context.sendTableKot,
    onCancelItem: app.context.cancelTableOrderItem, onCancelOrder: app.context.cancelTableOrder,
    onSendReception: () => assert.fail("Unexpected reception send"), kotPrinter: { type: "QZ Tray", name: "Kitchen", paper: "80mm", copies: 1 },
  });
  const byHandler = (name) => nodes(render()).find((node) => node.type === "button" && node.props.onClick?.name === name);
  const open = () => {
    nodes(render()).find((node) => node.type === "button" && hasClass(node, "table")).props.onClick();
    byHandler("startWaiterOrder").props.onClick();
    return render();
  };
  return { render, open, byHandler, printed };
}

test("Tables sends only the new noted tea line as an add-on while retaining the original bill", async () => {
  const app = appHarness([bill([tea({ qty: 2 })])]);
  await app.context.sendTableKot(app.orders[0]);
  const ui = tablesHarness(app);
  ui.open();
  const menu = nodes(ui.render()).find((node) => hasClass(node, "waiter-menu-grid"));
  nodes(menu).find((node) => node.type === "button").props.onClick();
  const note = nodes(ui.render()).find((node) => node.type === "textarea" && node.props["aria-label"] === "Note for Tea" && !node.props.readOnly);
  assert.ok(note, "A separately editable new line is available");
  note.props.onChange({ target: { value: "  Extra milk  " } });
  await ui.byHandler("printAndSendKot").props.onClick();
  assert.equal(app.orders[0].id, "TABLE-BILL-1");
  assert.equal(app.orders[0].orderNumber, "ORD-100");
  assert.equal(app.orders[0].items.length, 2);
  assert.equal(app.orders[0].items[0].qty, 2);
  assert.equal(app.orders[0].items[0].notes, "No sugar");
  assert.equal(app.kitchen.length, 2);
  assert.equal(app.kitchen[0].isAddon, true);
  assert.equal(app.kitchen[0].tableOrderId, "TABLE-BILL-1");
  assert.deepEqual(plain(app.kitchen[0].lineItems.map(({ qty, notes }) => ({ qty, notes }))), [{ qty: 1, notes: "Extra milk" }]);
  assert.equal(ui.printed.length, 1);
  assert.equal(ui.printed[0].order.kotPrintItems.length, 1);
  await ui.byHandler("printAndSendKot").props.onClick();
  assert.equal(app.kitchen.length, 2, "Unchanged items are not sent twice");
  assert.equal(ui.printed.length, 1, "No second paper job is created without additions");
});

test("actual partial-cancellation handlers notify the kitchen only for already sent quantities", async () => {
  const original = bill([tea({ qty: 5 })], { status: "KOT sent", kotQuantities: { "tea-original": 3 }, kotId: "OLD-KOT", kotIds: ["OLD-KOT"] });
  const app = appHarness([original], [{ id: "OLD-KOT", tableOrderId: original.id, status: "New", lineItems: [tea({ qty: 3 })], items: ["3 Tea - No sugar"] }]);
  const first = await app.context.cancelTableOrderItem(app.orders[0], app.orders[0].items[0], "Customer changed quantity", 1);
  assert.equal(first.items[0].qty, 4);
  assert.equal(app.kitchen.length, 1, "Cancelling an unsent quantity needs no kitchen cancellation");
  const second = await app.context.cancelTableOrderItem(first, first.items[0], "Customer changed quantity", 2);
  assert.equal(second.items[0].qty, 2);
  assert.equal(second.kotQuantities["tea-original"], 2);
  assert.equal(app.kitchen.length, 2);
  assert.match(app.kitchen[0].items[0], /^CANCEL 1 Tea.*No sugar/);
  assert.equal(app.kitchen[1].lineItems[0].qty, 2);
  assert.deepEqual(plain(app.ledger.map(({ qty, amount }) => ({ qty, amount }))), [{ qty: 2, amount: 20 }, { qty: 1, amount: 10 }]);
});

test("full-bill cancellation clears active totals, retains the original audit amount and closes kitchen tickets", async () => {
  const original = bill([tea({ qty: 5 }), tea({ lineId: "unsent", qty: 2, notes: "Extra milk" })], { status: "Ready for billing", kotQuantities: { "tea-original": 3 } });
  const app = appHarness([original], [{ id: "OLD-KOT", tableOrderId: original.id, status: "New", lineItems: [tea({ qty: 3 })] }]);
  const cancelled = await app.context.cancelTableOrder(original, "Guest cancelled the full bill");
  assert.equal(cancelled.id, original.id);
  assert.equal(cancelled.orderNumber, original.orderNumber);
  assert.equal(cancelled.status, "Cancelled");
  assert.equal(cancelled.itemCount, 0);
  assert.equal(cancelled.subtotal, 0);
  assert.equal(cancelled.items.length, 0);
  assert.equal(cancelled.cancelledItems.length, 2);
  assert.equal(app.ledger[0].amount, 70);
  assert.equal(app.ledger[0].qty, 7);
  assert.equal(app.kitchen[0].isCancellation, true);
  assert.ok(app.kitchen[0].items.includes("3 Tea — No sugar"));
  assert.ok(!app.kitchen[0].items.some((item) => item.includes("Extra milk")));
  assert.equal(app.kitchen[1].status, "Completed");
  assert.equal(app.kitchen[1].cancelled, true);
  assert.equal(JSON.parse(app.writes.get("vestora-tables-STORE-1"))[0].status, "Available");
});

test("cancelling the last line releases the table only when no other bill remains open", async () => {
  for (const hasOtherBill of [false, true]) {
    const original = bill([tea({ qty: 1 })]);
    const orders = hasOtherBill ? [original, bill([tea({ lineId: "other" })], { id: "OTHER-BILL", orderNumber: "ORD-200" })] : [original];
    const app = appHarness(orders);
    const cancelled = await app.context.cancelTableOrderItem(original, original.items[0], "Customer cancelled this tea", 1);
    assert.equal(cancelled.status, "Cancelled");
    const savedTables = JSON.parse(app.writes.get("vestora-tables-STORE-1"));
    assert.equal(savedTables[0].status, hasOtherBill ? "Occupied" : "Available");
  }
});

test("saving a stale or terminal bill fails before writing local state or creating a ticket", async () => {
  const current = bill([tea()], { revision: 2 });
  const app = appHarness([current]);
  await assert.rejects(app.context.saveTableOrder({ ...current, revision: 1 }), /changed on another screen/);
  app.context.tableOrdersRef.current = [{ ...current, status: "Paid" }];
  await assert.rejects(app.context.saveTableOrder(current), /already closed/);
  app.context.tableOrdersRef.current = [{ ...current, status: "Cancelled" }];
  await assert.rejects(app.context.saveTableOrder(current), /already closed/);
  assert.equal(app.writes.size, 0);
  assert.equal(app.kitchen.length, 0);
});

test("QR staff saves include edited line notes and the server revision, and cannot publish after a conflict", async () => {
  const current = bill([tea()], { source: "QR", publicUpdatedAt: "2026-11-23T09:00:00Z" });
  const requests = [];
  const app = appHarness([current], [], {
    cloudConfigured: true,
    cloudApiRequest: async (path, options) => { requests.push({ path, payload: JSON.parse(options.body) }); throw new Error("Order changed; reload it"); },
  });
  const changed = { ...current, items: [tea({ notes: "Extra milk" })] };
  await assert.rejects(app.context.saveTableOrder(changed), /Order changed/);
  assert.equal(requests[0].payload.expectedUpdatedAt, current.publicUpdatedAt);
  assert.equal(requests[0].payload.items[0].notes, "Extra milk");
  assert.equal(app.orders[0].items[0].notes, "No sugar");
  assert.equal(app.writes.size, 0);
  assert.equal(app.context.publicOrderSavesRef.current.size, 0);
});

test("QR polling preserves sent-line credits and kitchen batches when refreshing public item data", async () => {
  const sent = lines.createTableKotBatch(bill(), { id: "KOT-ORIGINAL", sentAt: "2026-11-23T08:59:00.000Z" }).order;
  const current = { ...sent, source: "QR", revision: 4, publicUpdatedAt: "2026-11-23T09:00:00.000Z" };
  const requests = [];
  const app = appHarness([current], [], { cloudConfigured: true, cloudApiList: async (...args) => { requests.push(args); return [publicRow(current)]; } });
  await app.context.refreshPublicOrders();
  assert.deepEqual(plain(app.orders[0].kotQuantities), { "tea-original": 3 });
  assert.deepEqual(plain(app.orders[0].kotBatches), plain(current.kotBatches));
  assert.deepEqual(plain(app.orders[0].kotIds), ["KOT-ORIGINAL"]);
  assert.equal(app.orders[0].revision, 4, "An unchanged public snapshot does not invalidate an editor");
  assert.equal(lines.createTableKotBatch(app.orders[0], { id: "SHOULD-NOT-RESEND", sentAt: "2026-11-23T09:01:00.000Z" }), null);
  assert.equal(requests[0][0], "public-orders");
  assert.ok(!requests[0][1].includes("open=1"), "Closed updates must be included in the poll");
});

test("QR closed statuses reach staff and prevent a previously open bill from being saved", async () => {
  for (const status of ["Paid", "Cancelled"]) {
    const current = bill(undefined, { source: "QR", revision: 2, publicUpdatedAt: "2026-11-23T09:00:00.000Z" });
    const app = appHarness([current], [], { cloudConfigured: true, cloudApiList: async () => [publicRow(current, { status, updated_at: "2026-11-23T09:01:00.000Z" })] });
    await app.context.refreshPublicOrders();
    assert.equal(app.orders[0].status, status);
    assert.equal(app.orders[0].revision, 3);
    await assert.rejects(app.context.saveTableOrder(current), /already closed/);
    assert.equal(app.writes.size, 0);
  }
});

test("a known QR bill outside the latest list still receives its terminal status", async () => {
  const current = bill(undefined, { source: "QR", revision: 2, publicUpdatedAt: "2026-11-23T09:00:00.000Z" });
  const requested = [];
  const app = appHarness([current], [], {
    cloudConfigured: true, cloudApiList: async () => [],
    cloudApiRequest: async (path) => { requested.push(path); return publicRow(current, { status: "Paid", updated_at: "2026-11-23T09:01:00.000Z" }); },
  });
  await app.context.refreshPublicOrders();
  assert.deepEqual(requested, [`public-orders/${current.id}`]);
  assert.equal(app.orders[0].status, "Paid");
  assert.equal(app.orders[0].revision, 3);
});

test("a newer QR snapshot invalidates old editors through both local revision and server compare-and-swap stamps", async () => {
  const current = bill(undefined, { source: "QR", revision: 2, publicUpdatedAt: "2026-11-23T09:00:00.000Z" });
  const newer = publicRow(current, { items: [tea({ qty: 4 })], item_count: 4, subtotal: 40, updated_at: "2026-11-23T09:01:00.000Z" });
  const app = appHarness([current], [], { cloudConfigured: true, cloudApiList: async () => [newer] });
  await app.context.refreshPublicOrders();
  assert.equal(app.orders[0].revision, 3);
  assert.equal(app.orders[0].items[0].qty, 4);
  await assert.rejects(app.context.saveTableOrder(current), /changed on another screen/);
  await assert.rejects(app.context.saveTableOrder({ ...current, revision: 3 }), /QR bill changed/);
  assert.equal(app.writes.size, 0);
});

test("QR rows being saved are ignored until the pending save lock has been released", async () => {
  const current = bill(undefined, { source: "QR", revision: 2, publicUpdatedAt: "2026-11-23T09:00:00.000Z" });
  const app = appHarness([current], [], { cloudConfigured: true, cloudApiList: async () => [publicRow(current, { items: [tea({ qty: 4 })], item_count: 4, subtotal: 40, updated_at: "2026-11-23T09:01:00.000Z" })] });
  app.context.publicOrderSavesRef.current.add(current.id);
  await app.context.refreshPublicOrders();
  assert.equal(app.orders[0].revision, 2);
  assert.equal(app.orders[0].items[0].qty, 3);
  assert.equal(app.orders[0].publicUpdatedAt, current.publicUpdatedAt);
  app.context.publicOrderSavesRef.current.delete(current.id);
  await app.context.refreshPublicOrders();
  assert.equal(app.orders[0].revision, 3);
  assert.equal(app.orders[0].items[0].qty, 4);
});

test("an older in-flight QR snapshot cannot replace a newer saved order", async () => {
  const current = bill([tea({ qty: 4 })], { source: "QR", revision: 3, publicUpdatedAt: "2026-11-23T09:02:00.000Z" });
  const app = appHarness([current], [], { cloudConfigured: true, cloudApiList: async () => [publicRow(current, { items: [tea({ qty: 1 })], subtotal: 10, item_count: 1, updated_at: "2026-11-23T09:01:00.000Z" })] });
  await app.context.refreshPublicOrders();
  assert.equal(app.orders[0].revision, 3);
  assert.equal(app.orders[0].items[0].qty, 4);
});

test("equal numeric revisions cannot hide a material edit from the save fingerprint guard", async () => {
  const stale = bill(undefined, { source: "QR", revision: 4, publicUpdatedAt: "2026-11-23T09:00:00.000Z" });
  const current = { ...stale, items: [tea({ notes: "Extra milk" })] };
  let requests = 0;
  const app = appHarness([current], [], { cloudConfigured: true, cloudApiRequest: async () => { requests += 1; assert.fail("Stale changes must be rejected before contacting the server"); } });
  await assert.rejects(app.context.saveTableOrder({ ...stale, expectedFingerprint: lines.tableOrderFingerprint(stale) }), /changed on another screen/);
  assert.equal(requests, 0);
  assert.equal(app.writes.size, 0);
  assert.equal(app.orders[0].items[0].notes, "Extra milk");
});

test("Reception rejects stale table checkouts before payment confirmation or financial posting", async () => {
  const original = bill(undefined, { revision: 2, status: "Ready for billing", publicUpdatedAt: "2026-11-23T09:00:00.000Z" });
  const posScope = source.slice(source.indexOf("function POS("), source.indexOf("function Tables("));
  for (const pending of [[], [{ ...original, revision: 3 }], [{ ...original, publicUpdatedAt: "2026-11-23T09:01:00.000Z" }], [{ ...original, items: [tea({ qty: 1 })] }]]) {
    const notices = [];
    const context = vm.createContext({
      checkoutBusy: { current: false }, tableActionBusyRef: { current: false }, sourceTableOrder: original, pendingTableOrders: pending,
      notify: (message) => notices.push(message),
      selectAutomaticOffer: () => assert.fail("Stale bills must stop before preparing payment"),
      onSale: () => assert.fail("A stale bill must not create a sale"),
      window: { confirm: () => assert.fail("A stale bill must not ask the user to confirm payment") },
    });
    vm.runInContext(functionSource(posScope, "completeCheckout"), context);
    assert.equal(await context.completeCheckout("UPI"), false);
    assert.match(notices[0], /changed or was cancelled.*Reload.*Reception/);
  }
});

test("stale table actions stop before reserving, consuming or cancelling kitchen stock", async () => {
  const stale = bill([tea()], { revision: 2, expectedFingerprint: "old" });
  const current = bill([tea()], { revision: 3 });
  const app = appHarness([current], [], {
    confirmKitchenOrder: () => assert.fail("Stale KOT must not reserve stock"),
    cancelKitchenOrder: () => assert.fail("Stale cancellation must not change stock"),
  });
  await assert.rejects(app.context.sendTableKot(stale), /changed on another screen/);
  await assert.rejects(app.context.cancelTableOrder(stale, "Customer request"), /changed on another screen/);
  await assert.rejects(app.context.cancelTableOrderItem(stale, tea(), "Customer request", 1), /changed on another screen/);
  assert.equal(app.writes.size, 0);
});

test("public customer ordering submits separate stable lines for the same product with different notes", async () => {
  const posted = [];
  const harness = componentHarness(customerSource, customerCode, "CustomerTableOrdering", {
    initial: { 0: [tea({ lineId: undefined, notes: "" })], 2: table, 7: false },
    globals: { cloudJson: async (path, options) => { posted.push({ path, payload: JSON.parse(options.body) }); return { orderNumber: "QR-100" }; } },
  });
  const render = () => harness.render();
  const addTea = () => nodes(render()).find((node) => node.type === "button" && hasClass(node, "customer-menu-item")).props.onClick();
  addTea();
  addTea();
  nodes(render()).find((node) => node.type === "textarea" && node.props["aria-label"] === "Note for Tea").props.onChange({ target: { value: " No sugar " } });
  addTea();
  const notes = nodes(render()).filter((node) => node.type === "textarea" && node.props["aria-label"] === "Note for Tea");
  assert.equal(notes.length, 2);
  notes[1].props.onChange({ target: { value: " Extra milk " } });
  await nodes(render()).find((node) => node.type === "form").props.onSubmit({ preventDefault: () => {} });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].path, "/api/public-order/orders/");
  const payload = posted[0].payload;
  assert.equal(payload.storeId, "STORE-1");
  assert.equal(payload.tableId, "T1");
  assert.deepEqual(payload.items.map(({ id, qty, notes }) => ({ id, qty, notes })), [{ id: "tea", qty: 2, notes: "No sugar" }, { id: "tea", qty: 1, notes: "Extra milk" }]);
  assert.equal(new Set(payload.items.map((item) => item.lineId)).size, 2);
  assert.match(text(render()), /Your order.*QR-100.*sent to the restaurant/);
});
