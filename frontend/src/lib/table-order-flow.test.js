import { customerRecordKey } from "./crm-customers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";
import * as lines from "./table-order-lines.js";
import * as production from "./production-transport.js";
import * as kotPrinting from "./kot-printing.js";
import { createKdsOrderFromBill, restaurantKitchenTickets } from "./restaurant-kds.js";
import { openBillsForTable } from "./table-bill-preview.js";
import { calculateInclusiveBill } from "./pos-bill-totals.js";
import { filterSellableMenuItems } from "./product-availability.js";
import { billVoidTarget, createVoidApproval } from "./void-approval.js";
import { posDraftBillId } from "./pos-drafts.js";
import { receiptChoiceForCustomer, wantsWhatsAppReceipt } from "./whatsapp-billing.js";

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
  let sales = [];
  let uuid = 0;
  const writes = new Map();
  const notices = [];
  const context = vm.createContext({
    ...lines, ...production, billVoidTarget, createKdsOrderFromBill,
    confirmKitchenOrder: async () => null, serveKitchenOrder: async () => null, cancelKitchenOrder: async () => null,
    tableOrdersRef: { current: orders.map(lines.normalizeTableOrder) },
    publicOrderSavesRef: { current: new Set() },
    tableOrdersChannelRef: { current: { postMessage: () => {} } },
    activeStore: { id: "STORE-1", name: "Shop", branch: "Main" },
    currentUser: { id: "waiter", name: "Waiter" }, currentShift: { id: "shift" },
    allowedModuleIds: ["pos"], cloudStateReady: true,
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
    setSalesLedger: (update) => { sales = update(sales); },
    kotPrinter: { enabled: false },
    crypto: { randomUUID: () => `${String(++uuid).padStart(8, "0")}-0000-0000-0000-000000000000` },
    notify: (message) => notices.push(message),
    ...overrides,
  });
  const appScope = source.slice(source.indexOf("function AuthenticatedApp("), source.indexOf("function CustomerTableOrdering("));
  ["assertTableOrderCurrent", "saveTableOrder", "sendTableKot", "reconcileTableAvailability", "recordTableCancellation", "cancelTableOrder", "cancelTableOrderItem", "prepareTableCheckout", "completeTableOrder", "recordSale"].forEach((name) => vm.runInContext(functionSource(appScope, name), context));
  const pollStart = appScope.indexOf("const refreshPublicOrders = async () => {");
  const pollEnd = appScope.indexOf("\n    refreshPublicOrders();", pollStart);
  assert.ok(pollStart >= 0 && pollEnd > pollStart, "The actual QR poll is available for regression testing");
  vm.runInContext(`let cancelled = false;\nlet refreshing = false;\n${appScope.slice(pollStart, pollEnd)}\nglobalThis.refreshPublicOrders = refreshPublicOrders;`, context);
  return { context, writes, notices, get orders() { return context.tableOrdersRef.current; }, get kitchen() { return kitchen; }, get ledger() { return ledger; }, get sales() { return sales; } };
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

test("Restaurant POS bills and sent table orders share KDS without listing ERP bills or duplicating settled tables", async () => {
  const sent = { id: "KOT-T1", tableOrderId: "table-1", status: "Preparing" };
  const app = appHarness([], [sent]);
  const sale = { id: "BILL-1", orderNumber: "ORD-1", orderType: "Dine-in", salesChannel: "Restaurant POS", items: [tea()] };
  await app.context.recordSale(sale);
  await app.context.recordSale(sale);
  await app.context.recordSale({ ...sale, id: "BILL-2", salesChannel: "Supermarket POS" });
  await app.context.recordSale({ ...sale, id: "BILL-3", salesChannel: "ERP POS" });
  await app.context.recordSale({ ...sale, id: "BILL-4", tableOrderId: "table-1" });
  assert.deepEqual(plain(app.sales.map((entry) => entry.id)).sort(), ["BILL-1", "BILL-2", "BILL-3", "BILL-4"]);
  assert.deepEqual(plain(app.kitchen.map((entry) => entry.id)), ["KOT-1", "KOT-T1"]);
  assert.deepEqual(plain(app.kitchen[0].items), ["3 Tea - No sugar"]);
  const historical = [
    { id: "KOT-2", table: "Dine-in" },
    { id: "KOT-X", billId: "BILL-3" },
    { id: "KOT-OLD", table: "Delivery" },
    { id: "KOT-RETAIL", table: "Retail" },
    { id: "KOT-ADDON", tableOrderId: "table-1", isAddon: true },
    { id: "KOT-CANCEL", tableOrderId: "table-1", isCancellation: true },
  ];
  assert.deepEqual(restaurantKitchenTickets([...app.kitchen, ...historical], app.sales).map((entry) => entry.id),
    ["KOT-1", "KOT-T1", "KOT-OLD", "KOT-ADDON", "KOT-CANCEL"]);
  assert.equal(createKdsOrderFromBill({ ...sale, training: true }), null);
});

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
    ...components, ...lines, ...kotPrinting, billVoidTarget, openBillsForTable, filterSellableMenuItems, React, useState,
    printReceiptWithQz: () => assert.fail("Unexpected bill print"),
    useRef: (value) => useState(() => ({ current: value }))[0],
    useEffect: () => {},
    useVoidApproval: () => ({ run: (action) => action(), pending: false, dialog: null }),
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

function tablesHarness(app, { globals = {}, printer = { type: "QZ Tray", name: "Kitchen", paper: "80mm", copies: 1 } } = {}) {
  const printed = [];
  const harness = componentHarness(tablesSource, tablesCode, "Tables", {
    seeds: { "vestora-floors-STORE-1": ["Main"], "vestora-tables-STORE-1": [table], "vestora-inventory-STORE-1": [] },
    globals: { printKotWithQz: async (options) => printed.push(options), ...globals },
  });
  const render = () => harness.render({
    storeId: "STORE-1", items: [tea({ lineId: undefined, notes: "" })], currentUser: { name: "Waiter" },
    notify: (message) => app.notices.push(message), canManageAll: false, tableOrders: app.orders,
    onSaveOrder: app.context.saveTableOrder, onSendKot: app.context.sendTableKot,
    onCancelItem: app.context.cancelTableOrderItem, onCancelOrder: app.context.cancelTableOrder,
    onSendReception: () => assert.fail("Unexpected reception send"), kotPrinter: printer,
  });
  const byHandler = (name) => nodes(render()).find((node) => node.type === "button" && node.props.onClick?.name === name);
  const open = () => {
    nodes(render()).find((node) => node.type === "button" && hasClass(node, "table")).props.onClick();
    byHandler("startWaiterOrder").props.onClick();
    return render();
  };
  return { render, open, byHandler, printed };
}

const cancellationDialog = (ui) => nodes(ui.render()).find((node) => node.props.onConfirm?.name === "confirmCancellation");

test("each table has a separate bill shortcut that opens its saved bills without changing orders", () => {
  const app = appHarness([bill(), bill([tea()], { id: "second", orderNumber: "ORD-101" }),
    bill([tea()], { id: "closed", status: "Paid" }), bill([tea()], { id: "other", tableId: "T2" })]);
  const ui = tablesHarness(app);
  const before = JSON.stringify(app.orders);
  const shortcut = nodes(ui.render()).find((node) => node.props["aria-label"] === "View and print bill for T1");
  assert.ok(shortcut);
  shortcut.props.onClick();
  const dialog = nodes(ui.render()).find((node) => node.props.renderReceipt);
  assert.equal(dialog.props.table.id, "T1");
  assert.deepEqual(plain(dialog.props.orders.map((order) => order.id)), ["TABLE-BILL-1", "second"]);
  assert.ok(!nodes(ui.render()).some((node) => hasClass(node, "waiter-order-modal")));
  dialog.props.onClose();
  assert.ok(!nodes(ui.render()).some((node) => node.props.renderReceipt));
  assert.equal(JSON.stringify(app.orders), before);
  assert.equal(app.writes.size, 0);
  assert.equal(app.kitchen.length, 0);
  assert.equal(app.ledger.length, 0);
});

async function confirmUiCancellation(ui, quantity) {
  cancellationDialog(ui).props.onReasonChange("Customer request");
  if (quantity !== undefined) cancellationDialog(ui).props.onQuantityChange(quantity);
  await cancellationDialog(ui).props.onConfirm({ preventDefault: () => {} });
}

function approvalHarness(notices = []) {
  let state;
  const requests = [];
  const gate = createVoidApproval({ storeId: "STORE-1", onChange: (value) => { state = value; }, onError: (message) => notices.push(message),
    request: async (path, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      assert.equal(body.action, "pos_item_delete");
      const challengeId = "11111111-1111-4111-8111-111111111111";
      if (path.endsWith("request")) return { challengeId, maskedPhone: "4321" };
      if (body.code !== "123456") throw new Error("Incorrect code");
      return { approvalToken: challengeId };
    },
  });
  return { gate, requests, get state() { return state; }, useVoidApproval: () => ({ run: gate.run, pending: Boolean(state), dialog: null }) };
}

test("table item and full bill cancellation wait for OTP before stock, ledger, and KOT changes", async () => {
  for (const fullBill of [false, true]) {
    let stockCalls = 0;
    const app = appHarness([bill([tea()], { status: "KOT sent", kotQuantities: { "tea-original": 3 } })], [], {
      cancelKitchenOrder: async () => { stockCalls++; },
    });
    const approval = approvalHarness(app.notices);
    const ui = tablesHarness(app, { globals: { useVoidApproval: approval.useVoidApproval } });
    ui.open();
    if (fullBill) ui.byHandler("requestCancelOrder").props.onClick();
    else nodes(ui.render()).find((node) => node.props["aria-label"] === "Cancel Tea").props.onClick();
    const before = JSON.stringify(app.orders);
    await confirmUiCancellation(ui, fullBill ? undefined : 1);
    assert.equal(approval.state.phase, "waiting");
    await approval.gate.verify("000000");
    assert.equal(JSON.stringify(app.orders), before);
    assert.equal(stockCalls, 0);
    assert.equal(app.ledger.length, 0);
    assert.equal(ui.printed.length, 0);
    ui.render();
    await approval.gate.verify("123456");
    assert.equal(stockCalls, 1);
    assert.equal(app.ledger.length, 1);
    assert.equal(ui.printed.length, 1);
    assert.equal(ui.printed[0].order.orderNumber, "ORD-100");
    assert.equal(ui.printed[0].order.kotPrintItems[0].qty, fullBill ? 3 : 1);
    assert.equal(app.orders[0].status, fullBill ? "Cancelled" : "KOT sent");
  }
});

test("cancelling table OTP keeps the order, stock and cancellation print unchanged", async () => {
  const app = appHarness([bill()], [], { cancelKitchenOrder: () => assert.fail("No stock changes without approval") });
  const approval = approvalHarness();
  const ui = tablesHarness(app, { globals: { useVoidApproval: approval.useVoidApproval } });
  ui.open();
  ui.byHandler("requestCancelOrder").props.onClick();
  const before = JSON.stringify(app.orders);
  await confirmUiCancellation(ui);
  approval.gate.cancel();
  await approval.gate.verify("123456");
  assert.equal(JSON.stringify(app.orders), before);
  assert.equal(app.writes.size, 0);
  assert.equal(app.ledger.length, 0);
  assert.equal(ui.printed.length, 0);
});

test("a table bill changed while awaiting OTP must be reopened before cancellation", async () => {
  const app = appHarness([bill()], [], { cancelKitchenOrder: () => assert.fail("No stock changes for a stale bill") });
  const approval = approvalHarness(app.notices);
  const ui = tablesHarness(app, { globals: { useVoidApproval: approval.useVoidApproval } });
  ui.open();
  ui.byHandler("requestCancelOrder").props.onClick();
  await confirmUiCancellation(ui);
  app.context.tableOrdersRef.current = [{ ...app.orders[0], revision: 1 }];
  ui.render();
  await approval.gate.verify("123456");
  assert.equal(app.orders[0].status, "Taking order");
  assert.equal(app.ledger.length, 0);
  assert.equal(ui.printed.length, 0);
  assert.match(app.notices.at(-1), /changed while waiting/);
});

function posVoidHarness(overrides = {}) {
  const voided = [], notices = [];
  const draftSaves = [];
  const approval = approvalHarness(notices);
  const cart = [tea()];
  const orderCreatedAt = "2026-11-26T10:15:00.000Z";
  const context = vm.createContext({ cart, billVoidTarget, posDraftBillId, orderCreatedAt, training: false,
    posDraftStateKey: "vestora-pos-drafts-STORE-1", draftOwnerKey: "restaurant:cashier",
    makePosDraft: () => ({ id: "regenerated-active-draft", orderNumber: "ORD-100", orderCreatedAt, items: context.cart }),
    saveActivePosDraft: async (...args) => { draftSaves.push(plain(args)); },
    orderNumber: "ORD-100", sourceTableOrder: null, posOrderType: "Dine-in",
    posBillRef: { current: { orderNumber: "ORD-100", orderCreatedAt, cart } }, voidApproval: { run: approval.gate.run },
    notify: (message) => notices.push(message), catalogItems: [], consolidateProductUnitCart: (items) => items,
    onVoidItem: (item) => voided.push(plain(item)),
    setCart: (update) => { context.cart = typeof update === "function" ? update(context.cart) : update; context.posBillRef.current = { orderNumber: context.orderNumber, orderCreatedAt: context.orderCreatedAt, cart: context.cart }; },
    ...overrides,
  });
  const posSource = source.slice(source.indexOf("function POS("), source.indexOf("function Tables("));
  ["getCartItemKey", "requirePosActionOtp", "removeItem", "changeQty"].forEach((name) => vm.runInContext(functionSource(posSource, name), context));
  return { context, voided, notices, approval, draftSaves };
}

test("POS deletion and minus quantity use OTP and record only the approved quantity", async () => {
  for (const quantity of [undefined, 1]) {
    const h = posVoidHarness();
    if (quantity === undefined) await h.context.removeItem("line:tea-original");
    else await h.context.changeQty("line:tea-original", -quantity);
    assert.equal(h.approval.state.phase, "waiting");
    assert.equal(h.context.cart[0].qty, 3);
    assert.equal(h.voided.length, 0);
    await h.approval.gate.verify("000000");
    assert.equal(h.context.cart[0].qty, 3);
    await h.approval.gate.verify("123456");
    assert.equal(h.voided[0].qty, quantity || 3);
    assert.equal(h.context.cart.reduce((sum, item) => sum + item.qty, 0), quantity ? 2 : 0);
    assert.equal(h.draftSaves.length, 2);
    assert.equal(h.draftSaves[0][3], undefined);
    assert.equal(h.draftSaves[1][3], "11111111-1111-4111-8111-111111111111");
    assert.equal(h.approval.requests[0].target.billId, "draft:ORD-100:2026-11-26T10:15:00.000Z");
    assert.equal(h.approval.requests[0].target.cancelBill, !quantity);
  }
});

test("a rejected approved POS draft save leaves the entered cart and void ledger unchanged", async () => {
  const h = posVoidHarness({ saveActivePosDraft: async (key, owner, draft, token) => {
    if (token) throw new Error("Approval no longer matches the saved draft");
  } });
  await h.context.removeItem("line:tea-original", 1);
  await h.approval.gate.verify("123456");
  assert.equal(h.context.cart[0].qty, 3);
  assert.equal(h.voided.length, 0);
  assert.match(h.notices.at(-1), /no longer matches/);
});

test("POS stale approvals never delete from another bill", async () => {
  const h = posVoidHarness();
  await h.context.removeItem("line:tea-original");
  h.context.posBillRef.current = { orderNumber: "ORD-200", cart: h.context.cart };
  await h.approval.gate.verify("123456");
  assert.equal(h.context.cart[0].qty, 3);
  assert.equal(h.voided.length, 0);
  assert.match(h.notices.at(-1), /changed while waiting/);
});

test("cancelling one of five sent items prints only that item under the original order ID", async () => {
  const items = ["Tea", "Coffee", "Dosa", "Idli", "Juice"].map((name, index) => tea({ id: `product-${index}`, lineId: `line-${index}`, name, qty: 1, notes: index === 0 ? "Less sugar" : "" }));
  const app = appHarness([bill(items)]);
  await app.context.sendTableKot(app.orders[0]);
  const ui = tablesHarness(app);
  ui.open();
  nodes(ui.render()).find((node) => node.props["aria-label"] === "Cancel Tea").props.onClick();
  await confirmUiCancellation(ui);
  assert.equal(app.orders[0].items.length, 4);
  assert.equal(ui.printed.length, 1);
  const printed = ui.printed[0].order;
  assert.equal(printed.id, "TABLE-BILL-1");
  assert.equal(printed.orderNumber, "ORD-100");
  assert.equal(printed.kotIsCancellation, true);
  assert.deepEqual(plain(printed.kotPrintItems.map(({ qty, name, notes }) => ({ qty, name, notes }))), [{ qty: 1, name: "Tea", notes: "Less sugar" }]);
  const slip = nodes(ui.render()).find((node) => hasClass(node, "waiter-print-slip"));
  assert.match(text(slip), /CANCELLATION KOT.*ORD-100.*STOP PREPARATION.*Customer request.*CANCEL 1 x Tea/);
  assert.doesNotMatch(text(slip), /Coffee|Dosa|Idli|Juice/);

  nodes(ui.render()).find((node) => node.type === "button" && text(node) === "Reprint cancellation KOT").props.onClick();
  assert.equal(ui.printed.length, 2);
  assert.equal(ui.printed[0].order.kotIsReprint, false);
  assert.equal(ui.printed[1].order.kotIsReprint, true);
  assert.equal(app.orders[0].cancellations.length, 1, "Reprinting must not cancel another item");
  assert.equal(app.orders[0].items.length, 4);
});

test("full cancellation prints sent quantities and hides the KOT after the table closes", async () => {
  const original = bill([tea({ qty: 5 }), tea({ lineId: "new", name: "Coffee", qty: 1 })], { status: "KOT sent", kotQuantities: { "tea-original": 3 } });
  const app = appHarness([original]);
  const ui = tablesHarness(app);
  ui.open();
  ui.byHandler("requestCancelOrder").props.onClick();
  await confirmUiCancellation(ui);
  assert.equal(app.orders[0].status, "Cancelled");
  assert.equal(ui.printed.length, 1);
  assert.equal(ui.printed[0].order.kotCancellationType, "order");
  assert.deepEqual(plain(ui.printed[0].order.kotPrintItems.map(({ name, qty }) => ({ name, qty }))), [{ name: "Tea", qty: 3 }]);
  assert.ok(!nodes(ui.render()).some((node) => hasClass(node, "waiter-order-modal")));
  const reopened = tablesHarness(app);
  nodes(reopened.render()).find((node) => node.type === "button" && hasClass(node, "table")).props.onClick();
  assert.ok(!nodes(reopened.render()).some((node) => node.type === "button" && text(node) === "Reprint cancellation KOT"));
  assert.equal(reopened.printed.length, 0);
  assert.equal(app.orders[0].cancellations.length, 1);
});

test("pending items need no cancellation paper and failed cancellation never prints", async () => {
  for (const failSave of [false, true]) {
    const original = bill([tea({ qty: 5 })], { status: "KOT sent", kotQuantities: { "tea-original": 3 } });
    const app = appHarness([original], [], failSave ? { cancelKitchenOrder: async () => { throw new Error("Could not save cancellation"); } } : {});
    const ui = tablesHarness(app);
    ui.open();
    nodes(ui.render()).find((node) => node.props["aria-label"] === "Cancel Tea").props.onClick();
    await confirmUiCancellation(ui, failSave ? 3 : 1);
    assert.equal(ui.printed.length, 0);
    assert.equal(app.orders[0].items[0].qty, failSave ? 5 : 4);
  }
});

test("a printer failure keeps the cancellation saved and offers a safe reprint", async () => {
  const app = appHarness([bill([tea()], { status: "KOT sent", kotQuantities: { "tea-original": 3 } })]);
  const ui = tablesHarness(app, { globals: { printKotWithQz: async () => { throw new Error("Printer offline"); } } });
  ui.open();
  nodes(ui.render()).find((node) => node.props["aria-label"] === "Cancel Tea").props.onClick();
  await confirmUiCancellation(ui, 1);
  assert.equal(app.orders[0].items[0].qty, 2);
  assert.equal(app.orders[0].cancellations.length, 1);
  assert.ok(app.notices.some((notice) => /Cancellation saved.*Printer offline.*Reprint cancellation KOT/.test(notice)));
  assert.ok(nodes(ui.render()).some((node) => node.type === "button" && text(node) === "Reprint cancellation KOT"));
});

test("system printing also receives a cancellation slip without sending another kitchen order", async () => {
  let printCalls = 0;
  const app = appHarness([bill([tea()], { status: "KOT sent", kotQuantities: { "tea-original": 3 } })]);
  const ui = tablesHarness(app, { printer: { type: "Network", name: "Kitchen" }, globals: { window: { setTimeout: (callback) => callback(), print: () => { printCalls += 1; } } } });
  ui.open();
  nodes(ui.render()).find((node) => node.props["aria-label"] === "Cancel Tea").props.onClick();
  await confirmUiCancellation(ui, 1);
  assert.equal(printCalls, 1);
  assert.equal(ui.printed.length, 0);
  assert.equal(app.kitchen.filter((ticket) => ticket.isCancellation).length, 1);
  assert.match(text(nodes(ui.render()).find((node) => hasClass(node, "waiter-print-slip"))), /CANCELLATION KOT.*ORD-100.*CANCEL 1 x Tea/);
});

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

test("saved table cancellation carries the scoped grant to stock and waits for the bill server ACK", async () => {
  const original = bill([tea({ qty: 3 })], { status: "KOT sent", kotQuantities: { "tea-original": 3 } });
  const token = "11111111-1111-4111-8111-111111111111";
  let app, saved = false, effect;
  app = appHarness([original], [], { cloudConfigured: true,
    cancelKitchenOrder: async (...args) => {
      effect = args;
      assert.equal(app.orders[0].items[0].qty, 3);
      assert.equal(app.writes.size, 0);
    },
    saveApprovedTableOrder: async (order, approvalToken) => {
      assert.equal(approvalToken, token);
      assert.equal(app.orders[0].items[0].qty, 3);
      assert.equal(app.writes.size, 0);
      saved = true;
      return [order];
    },
  });
  const updated = await app.context.cancelTableOrderItem(app.orders[0], app.orders[0].items[0], "Customer request", 1, false, token);
  assert.equal(saved, true);
  assert.equal(effect[6], token);
  assert.deepEqual(plain(effect[7]), billVoidTarget(original, updated));
  assert.equal(app.orders[0].items[0].qty, 2);
  assert.equal(app.ledger.length, 1);
});

test("a rejected saved bill mutation retains its visible original and creates no cancellation paper", async () => {
  const original = bill([tea({ qty: 3 })], { status: "KOT sent", kotQuantities: { "tea-original": 3 } });
  const app = appHarness([original], [], { cloudConfigured: true,
    saveApprovedTableOrder: async () => { throw new Error("Approval expired; request a new code"); },
  });
  await assert.rejects(app.context.cancelTableOrderItem(app.orders[0], app.orders[0].items[0], "Customer request", 1, false,
    "11111111-1111-4111-8111-111111111111"), /Approval expired/);
  assert.equal(app.orders[0].items[0].qty, 3);
  assert.equal(app.writes.size, 0);
  assert.equal(app.ledger.length, 0);
  assert.equal(app.kitchen.length, 0);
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
      checkoutBusy: { current: false }, tableActionBusyRef: { current: false }, sourceTableOrder: original, pendingTableOrders: pending, tableCheckout: null,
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

function tableCheckoutHarness(app, { terminal = false, collect = async () => {}, confirm = true } = {}) {
  const snapshot = plain(app.orders[0]);
  const total = calculateInclusiveBill(snapshot.items);
  const pendingStorage = new Map(), state = {}, completed = [];
  const posScope = source.slice(source.indexOf("function POS("), source.indexOf("function Tables("));
  const checkoutSource = functionSource(posScope, "completeCheckout");
  const setters = Object.fromEntries([...checkoutSource.matchAll(/\b(set[A-Z]\w*)\(/g)].map((match) => [match[1], (value) => { state[match[1]] = value; }]));
  const context = vm.createContext({
    ...lines, ...total, ...setters,
    checkoutBusy: { current: false }, tableActionBusyRef: { current: false }, checkoutBill: { current: null },
    sourceTableOrder: snapshot, pendingTableOrders: app.orders,
    tableCheckout: { order: snapshot, prepare: app.context.prepareTableCheckout, onComplete: (receipt) => completed.push(receipt) },
    training: false, cloudConfigured: false, isSupermarket: false, online: true, kitchenState: { enabled: true },
    cart: plain(snapshot.items), checkoutTotal: total.total, billTotal: total.total, totalDiscount: 0, exchangeDraft: null, exchangeAmount: 0,
    posOffers: [], appliedCouponCode: "", customerMobile: "", customerName: "", customerLocation: "", whatsappReceiptOptIn: false, wantsWhatsAppReceipt,
    customerNameValid: true, customerMobileValid: true, orderHistory: [], customerOfferHistory: [], posOrderType: "Dine-in",
    calculatePosOffer: () => ({}), selectAutomaticOffer: () => ({ amount: 0, lineDiscounts: [] }), selectCouponOffer: () => ({ amount: 0, lineDiscounts: [] }),
    appliedOffer: null, offerDiscount: 0, offerCalculation: { lineDiscounts: [] },
    appliedWalletRedemption: 0, appliedLoyaltyRedemption: 0, selectedBillCustomer: null, customerRecordKey, normalizedCustomerStore: { creditLimits: {} },
    hasPineLabsBridge: () => terminal, cloudUpi: false, pricingMode: "Retail", orderNumber: snapshot.orderNumber,
    orderCreatedAt: "2026-11-26T10:15:00.000Z",
    currentUser: { id: "cashier", name: "Counter cashier" }, storeId: "STORE-1", stockLocation: "kitchen",
    roundOffEnabled: false, roundOffAdjustment: 0, normalizeLoyaltySettings: () => null,
    crypto: { randomUUID: () => "test-receipt-0000" },
    checkoutStorageKey: `table-pending-${snapshot.id}`, legacyCheckoutKey: "legacy-pending",
    localStorage: { setItem: (key, value) => pendingStorage.set(key, value), getItem: (key) => pendingStorage.get(key), removeItem: (key) => pendingStorage.delete(key) },
    loadStoredObject: (key) => pendingStorage.has(key) ? JSON.parse(pendingStorage.get(key)) : null,
    window: { confirm: () => confirm }, formatMoney: (value) => `Rs ${value}`,
    confirmKitchenOrder: () => assert.fail("A table payment must use its existing stock order"), loadKitchen: async () => ({ enabled: true }),
    collectTerminalPayments: collect, onTableOrderPaid: app.context.completeTableOrder, onSale: app.context.recordSale,
    billingPrinter: {}, unitStockRequirements: new Map(), foodStockRequirements: new Map(),
    notify: (message) => app.notices.push(message),
  });
  vm.runInContext(functionSource(posScope, "rejectPayment"), context);
  vm.runInContext(checkoutSource, context);
  return { context, state, completed, pendingStorage, pay: (method, payments = []) => context.completeCheckout(method, payments, method === "Cash" ? { cashReceived: total.total } : {}) };
}

test("ordinary POS keeps its entered draft until the matching sale is acknowledged", async () => {
  const app = appHarness([bill([tea({ qty: 2 })])]);
  const ui = tableCheckoutHarness(app);
  ui.context.tableCheckout = null;
  ui.context.sourceTableOrder = null;
  ui.context.confirmKitchenOrder = async () => null;
  let finish, entered;
  const started = new Promise((resolve) => { entered = resolve; });
  ui.context.onSale = () => { entered(); return new Promise((resolve) => { finish = resolve; }); };
  const payment = ui.pay("Cash");
  await started;
  assert.equal(ui.state.setCart, undefined);
  assert.ok(ui.context.checkoutBill.current);
  finish();
  const receipt = await payment;
  assert.equal(receipt.orderCreatedAt, "2026-11-26T10:15:00.000Z");
  assert.deepEqual(plain(ui.state.setCart), []);
  assert.equal(ui.context.checkoutBill.current, null);
});

test("failed sale synchronization retains the recoverable paid draft instead of clearing its entered items", async () => {
  const app = appHarness([bill([tea({ qty: 2 })])]);
  const ui = tableCheckoutHarness(app);
  ui.context.tableCheckout = null;
  ui.context.sourceTableOrder = null;
  ui.context.confirmKitchenOrder = async () => null;
  ui.context.onSale = async () => { throw new Error("Cloud unavailable"); };
  assert.equal(await ui.pay("Cash"), false);
  assert.equal(ui.state.setCart, undefined);
  assert.ok(ui.context.checkoutBill.current);
  assert.equal(ui.pendingStorage.size, 1);
  assert.match(ui.state.setPaymentError, /Keep this bill open and retry/);
});

test("direct table payment records a sale in the current shift and frees only the settled table", async () => {
  for (const method of ["Cash", "UPI", "Card", "Split"]) {
    const stockCalls = [];
    const app = appHarness([bill([tea({ qty: 2 })])], [], {
      confirmKitchenOrder: async (store, order) => { stockCalls.push(["confirm", store, order.id]); },
      serveKitchenOrder: async (store, id, items, key) => { stockCalls.push(["serve", store, id, key]); },
    });
    const ui = tableCheckoutHarness(app);
    const receipt = await ui.pay(method, method === "Split" ? [{ method: "Cash", amount: 5 }, { method: "UPI", amount: 15 }] : []);
    assert.equal(app.sales.length, 1);
    assert.equal(receipt.orderNumber, "ORD-100");
    assert.equal(receipt.tableOrderId, "TABLE-BILL-1");
    assert.equal(receipt.items[0].notes, "No sugar");
    assert.equal(receipt.total, 20);
    assert.equal(receipt.payment, method);
    assert.equal(app.sales[0].shiftId, "shift");
    assert.equal(app.sales[0].storeId, "STORE-1");
    assert.equal(app.orders[0].status, "Paid");
    assert.equal(app.orders[0].billId, receipt.id);
    assert.equal(JSON.parse(app.writes.get("vestora-tables-STORE-1"))[0].status, "Available");
    assert.equal(stockCalls[1][3], "table-service:TABLE-BILL-1");
    assert.equal(app.kitchen.length, 0, "Settling must not create a duplicate KOT");
    assert.equal(ui.pendingStorage.size, 0);
    assert.equal(ui.completed.length, 1);
    assert.equal(await ui.pay(method), false, "A late second click cannot create another receipt");
    assert.equal(app.sales.length, 1);
  }
});

test("completing a sale includes the attached customer's WhatsApp receipt choice", async () => {
  for (const requested of [true, false]) {
    const app = appHarness([bill([tea({ qty: 2 })])]);
    const ui = tableCheckoutHarness(app);
    ui.context.cloudConfigured = true;
    ui.context.customerMobile = "7510322280";
    ui.context.whatsappReceiptOptIn = requested;
    const receipt = await ui.pay("Cash");
    assert.equal(receipt.customerMobile, "7510322280");
    assert.equal(receipt.whatsappReceiptOptIn === true, requested);
    assert.equal(app.sales[0].whatsappReceiptOptIn === true, requested);
  }
});

test("settling one bill keeps a table occupied while another bill is open and does not serve reception stock twice", async () => {
  const app = appHarness([bill(undefined, { status: "Ready for billing" }), bill(undefined, { id: "second", orderNumber: "ORD-101" })], [], {
    confirmKitchenOrder: () => assert.fail("Reception already reserved stock"),
    serveKitchenOrder: () => assert.fail("Reception already served this order"),
  });
  const ui = tableCheckoutHarness(app);
  await ui.pay("Cash");
  assert.equal(app.orders[1].status, "Taking order");
  assert.equal(JSON.parse(app.writes.get("vestora-tables-STORE-1"))[0].status, "Occupied");
});

test("invalid split and missing cashier access do not settle the bill", async () => {
  for (const kind of ["split", "no-shift", "no-access"]) {
    const app = appHarness([bill()], [], kind === "no-shift" ? { currentShift: null } : kind === "no-access" ? { allowedModuleIds: ["tables"] } : {});
    const ui = tableCheckoutHarness(app);
    const result = await ui.pay(kind === "split" ? "Split" : "UPI", kind === "split" ? [{ method: "Cash", amount: 2 }, { method: "UPI", amount: 3 }] : []);
    assert.equal(result, false, kind);
    assert.equal(app.sales.length, 0, kind);
    assert.equal(app.orders[0].status, "Taking order", kind);
    assert.equal(ui.completed.length, 0, kind);
  }
});

test("manual UPI and card payments complete from checkout without a browser confirmation", async () => {
  for (const method of ["UPI", "Card"]) {
    const app = appHarness([bill()]);
    const ui = tableCheckoutHarness(app);
    ui.context.window.confirm = () => assert.fail("Manual payment must complete without a browser confirmation");
    const receipt = await ui.pay(method);
    assert.equal(receipt.payment, method);
    assert.equal(receipt.paymentStatus, "Manually confirmed");
    assert.equal(app.sales.length, 1);
    assert.equal(app.orders[0].status, "Paid");
    assert.equal(ui.completed.length, 1);
    assert.equal(ui.pendingStorage.size, 0);
  }
});

test("stock or terminal failure retains the same recoverable payment and retry posts a single receipt", async () => {
  let attempts = 0;
  const references = [];
  const app = appHarness([bill()]);
  const ui = tableCheckoutHarness(app, { terminal: true, collect: async ({ bill }) => {
    references.push(bill.id);
    if (++attempts === 1) throw new Error("Payment pending on terminal");
    bill.paymentStatus = "Terminal confirmed";
  } });
  assert.equal(await ui.pay("Card"), false);
  assert.equal(app.sales.length, 0);
  assert.equal(app.orders[0].status, "Taking order");
  assert.equal(ui.pendingStorage.size, 1);
  await ui.pay("Card");
  assert.equal(references[0], references[1]);
  assert.equal(app.sales.length, 1);
  assert.equal(app.sales[0].paymentStatus, "Terminal confirmed");
  assert.equal(ui.completed.length, 1);
});

test("a stale table snapshot cannot start stock or payment work, including same-revision item edits", async () => {
  const app = appHarness([bill()], [], { confirmKitchenOrder: () => assert.fail("Stale order must not reserve stock") });
  const ui = tableCheckoutHarness(app);
  app.context.tableOrdersRef.current = [{ ...app.orders[0], items: [tea({ notes: "Extra milk" })] }];
  assert.equal(await ui.pay("Cash"), false);
  assert.equal(app.sales.length, 0);
  assert.equal(app.orders[0].status, "Taking order");
  assert.match(ui.state.setPaymentError, /changed on another screen/);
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
