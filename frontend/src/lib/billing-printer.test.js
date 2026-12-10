import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";
import { defaultBillingPrinter, loadBillingPrinter, billingPrintOptions } from "./billing-printer.js";
import { isBusinessKey } from "./business-state.js";

const storage = (values) => ({ getItem: (key) => values[key] ?? null });
const source = readFileSync(new URL("../main.jsx", import.meta.url), "utf8");
const billing = { ...defaultBillingPrinter, enabled: true, status: "Connected", name: "Counter", paper: "58mm", copies: 2 };

test("legacy billing choice migrates independently of kitchen paper, copies and automation", () => {
  const legacy = { type: "QZ Tray", name: "Essae PR-55", paper: "80mm", copies: 5, autoPrint: true, autoPrintBill: false };
  const saved = loadBillingPrinter(storage({ "vestora-kot-printer": JSON.stringify(legacy) }), "58mm");
  assert.equal(saved.name, legacy.name);
  assert.equal(saved.paper, "58mm");
  assert.equal(saved.copies, 1);
  assert.equal(saved.autoPrint, false);
  assert.equal(saved.enabled, true);
  saved.name = "Counter";
  assert.equal(legacy.name, "Essae PR-55");
});

test("saved billing choice and disconnect survive reload and later KOT changes", () => {
  const saved = loadBillingPrinter(storage({
    "vestora-billing-printer": JSON.stringify({ ...billing, enabled: false }),
    "vestora-kot-printer": JSON.stringify({ type: "QZ Tray", name: "Kitchen" }),
  }));
  assert.equal(saved.name, "Counter");
  assert.equal(saved.enabled, false);
  assert.equal(saved.status, "Disconnected");
  assert.equal(billingPrintOptions(saved), null);
  assert.equal(isBusinessKey("vestora-billing-printer"), false);
});

test("new and malformed settings default to an unconfigured billing printer", () => {
  assert.deepEqual(loadBillingPrinter(storage({})), defaultBillingPrinter);
  assert.deepEqual(loadBillingPrinter(storage({ "vestora-billing-printer": "broken", "vestora-kot-printer": "[]" })), defaultBillingPrinter);
});

test("existing and legacy automatic billing preferences become click-to-print", () => {
  const legacy = loadBillingPrinter(storage({ "vestora-kot-printer": JSON.stringify({ type: "QZ Tray", name: "Counter", autoPrintBill: true }) }));
  const saved = loadBillingPrinter(storage({ "vestora-billing-printer": JSON.stringify({ ...billing, autoPrint: true }) }));
  assert.equal(legacy.autoPrint, false);
  assert.equal(saved.autoPrint, false);
  assert.equal(saved.name, "Counter");
  assert.equal(saved.enabled, true);
});

test("billing reconnects after reload with its own paper and copies", () => {
  const saved = loadBillingPrinter(storage({ "vestora-billing-printer": JSON.stringify(billing) }));
  assert.deepEqual(billingPrintOptions(saved), { printerName: "Counter", paper: "58mm", copies: 2 });
});

test("Android bills carry paper-feed and cut preferences without changing desktop printing", () => {
  const mobile = { ...billing, type: "Android / RawBT", copies: 8 };
  assert.deepEqual(billingPrintOptions(mobile), { transport: "rawbt", printerName: "Counter", paper: "58mm", copies: 5, autoCut: true });
  assert.equal(billingPrintOptions({ ...mobile, autoCut: false }).autoCut, false);
  assert.equal(billingPrintOptions({ ...mobile, enabled: false }), null);
  assert.equal(billingPrintOptions({ ...mobile, type: "Thermal LAN printer" }), null);
  const saved = loadBillingPrinter(storage({ "vestora-billing-printer": JSON.stringify({ ...mobile, autoCut: false }) }));
  assert.equal(saved.autoCut, false);
  assert.equal(billingPrintOptions(saved).transport, "rawbt");
});
test("explicit confirmed-UPI printing preference survives reload without enabling legacy automation", () => {
  const saved = loadBillingPrinter(storage({ "vestora-billing-printer": JSON.stringify({ ...billing, autoPrintUpi: true }) }));
  assert.equal(saved.autoPrintUpi, true);
  assert.equal(saved.autoPrint, false);
  const malformed = loadBillingPrinter(storage({ "vestora-billing-printer": JSON.stringify({ ...billing, autoPrintUpi: "false" }) }));
  assert.equal(malformed.autoPrintUpi, false);
});

test("refund auto-print preference survives reload and is disabled unless explicitly enabled", () => {
  const saved = loadBillingPrinter(storage({ "vestora-billing-printer": JSON.stringify({ ...billing, autoPrintRefund: true }) }));
  assert.equal(saved.autoPrintRefund, true);
  const defaulted = loadBillingPrinter(storage({ "vestora-billing-printer": JSON.stringify({ ...billing, autoPrintRefund: "true" }) }));
  assert.equal(defaulted.autoPrintRefund, false);
});

function extractFunction(name) {
  const start = source.indexOf(`  async function ${name}(`);
  assert.ok(start > 0);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

test("refund receipt prints to the configured thermal printer and opens an A4 PDF dialog", async () => {
  const calls = [], dialogs = [], listeners = [];
  const context = vm.createContext({
    training: false, billingPrinter: billing, completedRefund: { id: "refund-1" }, billingPrintOptions,
    isAndroidPrintingDevice: () => false,
    printReceiptWithQz: async (options) => calls.push(options),
    setRawBtPrintRequest: () => assert.fail("Desktop printer should use QZ Tray"),
    notify: () => {},
    document: { body: { classList: { add: (...names) => calls.push({ addClass: names }), remove: (...names) => calls.push({ removeClass: names }) } } },
    window: { addEventListener: (...args) => listeners.push(args) },
    openSystemPrintDialog: (...args) => dialogs.push(args),
  });
  vm.runInContext(extractFunction("printRefundReceipt"), context);
  await context.printRefundReceipt(false);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { printerName: "Counter", paper: "58mm", copies: 2, selector: ".refund-print-receipt", autoCut: true });
  context.printRefundReceipt(true);
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0][0], "printing-refund-receipt");
  assert.match(dialogs[0][1], /Save as PDF/);
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0][0], "afterprint");
});

for (const [name, selector] of [["printCompletedBill", ".completed-print-receipt:not(.history-print-receipt)"], ["reprintHistoryBill", ".history-print-receipt"]]) {
  test(`${name} sends the bill to the billing printer and respects disconnect`, async () => {
    const calls = [], fallbacks = [], notices = [];
    const context = vm.createContext({
      training: false,
      billingPrinter: billing, kotPrinter: { ...billing, name: "Kitchen" }, billingPrintOptions,
      completedBill: { id: "test" }, selectedHistoryBill: { id: "old" },
      printReceiptWithQz: async (options) => calls.push(options), notify: (message) => notices.push(message), setAutoPrintStatus: (message) => notices.push(message),
      window: { confirm: () => true },
      openSystemPrintDialog: (...args) => fallbacks.push(args),
    });
    vm.runInContext(extractFunction(name), context);
    await context[name]();
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ printerName: "Counter", paper: "58mm", copies: 2, selector, autoCut: true }]);
    context.billingPrinter = { ...billing, enabled: false };
    await context[name]();
    assert.equal(calls.length, 1);
    assert.equal(fallbacks.length, 0);
    assert.ok(notices.some((message) => message.includes("Connect the billing receipt printer")));
    context.training = true;
    context.billingPrinter = billing;
    await context[name]();
    assert.equal(calls.length, 1, "Training must never send a bill to the live printer");
    assert.equal(fallbacks.length, 1, "Training may open a marked print preview");
  });

  test(`${name} shows QZ errors instead of silently opening browser print`, async () => {
    const notices = [];
    const context = vm.createContext({ training: false, billingPrinter: billing, billingPrintOptions,
      completedBill: { id: "test" }, selectedHistoryBill: { id: "old" },
      printReceiptWithQz: async () => { throw new Error("Printer offline"); },
      notify: (message) => notices.push(message), setAutoPrintStatus: (message) => notices.push(message),
      openSystemPrintDialog: () => assert.fail("QZ failure must not silently start browser printing") });
    vm.runInContext(extractFunction(name), context);
    await context[name]();
    assert.ok(notices.some((message) => message.includes("Printer offline")));
  });

  test(`${name} prepares Android printing without dispatching a duplicate desktop or system job`, async () => {
    const requests = [], notices = [];
    const context = vm.createContext({
      training: false,
      billingPrinter: { ...billing, type: "Android / RawBT" }, billingPrintOptions,
      completedBill: { id: "test" }, selectedHistoryBill: { id: "old" },
      isAndroidPrintingDevice: () => true, setRawBtPrintRequest: (request) => requests.push(request),
      printReceiptWithQz: () => assert.fail("Mobile jobs must not use QZ"),
      openSystemPrintDialog: () => assert.fail("No automatic second print route"),
      notify: (notice) => notices.push(notice),
    });
    vm.runInContext(extractFunction(name), context);
    await context[name]();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].autoCut, true);
    assert.equal(requests[0].selector, name === "printCompletedBill" ? ".completed-print-receipt:not(.history-print-receipt)" : selector);
    context.isAndroidPrintingDevice = () => false;
    await context[name]();
    assert.equal(requests.length, 1);
    assert.match(notices[0], /Android phone or tablet/);
  });
}

const setupStart = source.indexOf("function PrinterConnectionSetup(");
const setupSource = source.slice(setupStart, source.indexOf("\nfunction buildSettingsDefaults", setupStart));
const { code: setupCode } = await transformWithEsbuild(setupSource, "printer-setup.jsx", { loader: "jsx", jsx: "transform" });
const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: "fragment" };
const printerIcons = Object.fromEntries(["Printer", "ReceiptText", "ShieldCheck", "Search", "KeyRound", "Store"].map(name => [name, "svg"]));
const nodes = (tree) => !tree || typeof tree !== "object" ? [] : [tree, ...(tree.children || []).flatMap((child) => Array.isArray(child) ? child.flatMap(nodes) : nodes(child))];
const label = (tree) => typeof tree === "string" ? tree : tree?.children?.map(label).join("") || "";

test("billing settings describe automatic table settlement printing and retain the separate Pine Labs option", () => {
  const context = vm.createContext({ React, ...printerIcons, useEffect: () => {}, useRef: (value) => ({ current: value }), useState: (value) => [value, () => {}], printerChoices: [] });
  vm.runInContext(setupCode, context);
  const tree = context.PrinterConnectionSetup({ purpose: "billing", printer: { ...billing, autoPrint: true }, setPrinter: () => {}, canManage: true, notify: () => {} });
  assert.ok(label(tree).includes("Auto print after confirmed Pine Labs UPI payment"));
  assert.ok(label(tree).includes("Table bills print automatically after settlement"));
  const cutter = nodes(tree).find((node) => node.type === "label" && label(node).includes("Automatically cut table bills"));
  assert.equal(nodes(cutter).find((node) => node.type === "input").props.checked, true);
});

test("billing settings connect, test and disconnect independently of the shared QZ session", async () => {
  let printer = { ...defaultBillingPrinter };
  const printed = [], notices = [];
  const context = vm.createContext({
    React, ...printerIcons, useEffect: () => {}, useRef: (value) => ({ current: value }), useState: (value) => [value, () => {}], printerChoices: [],
    connectQzTray: async () => ["Counter", "Kitchen"],
    preferredQzPrinter: async () => "Counter", billingPrintOptions,
    printReceiptWithQz: async (options) => printed.push(options),
    printKotWithQz: async () => assert.fail("Billing must not print a KOT"),
  });
  vm.runInContext(setupCode, context);
  const render = () => context.PrinterConnectionSetup({ purpose: "billing", printer, setPrinter: (update) => { printer = update(printer); }, canManage: true, notify: (message) => notices.push(message) });
  const button = (text) => nodes(render()).find((node) => node.type === "button" && label(node) === text);
  await button("Connect printer").props.onClick();
  assert.equal(printer.enabled, false, "Two installed printers need an explicit billing choice");
  const name = nodes(render()).find((node) => node.type === "input" && node.props.placeholder === "Select or enter printer name");
  name.props.onChange({ target: { value: "Counter" } });
  await button("Connect printer").props.onClick();
  assert.equal(printer.name, "Counter");
  assert.equal(printer.enabled, true);
  const paper = nodes(render()).find((node) => node.type === "select" && node.props.value === "80mm");
  paper.props.onChange({ target: { value: "58mm" } });
  assert.equal(printer.enabled, true);
  await button("Test bill").props.onClick();
  assert.equal(printed[0].printerName, "Counter");
  assert.equal(printed[0].paper, "58mm");
  assert.equal(printed[0].selector, ".billing-test-receipt");
  assert.equal(printed[0].autoCut, true);
  await button("Disconnect").props.onClick();
  assert.equal(printer.enabled, false);
  assert.ok(notices.includes("Billing printer disconnected"));
});

test("kitchen settings still test KOT tickets and have no customer bill toggle", async () => {
  const printed = [];
  const context = vm.createContext({ React, ...printerIcons, useEffect: () => {}, useRef: (value) => ({ current: value }), useState: (value) => [value, () => {}], printerChoices: [], printKotWithQz: async (options) => printed.push(options) });
  vm.runInContext(setupCode, context);
  const tree = context.PrinterConnectionSetup({ purpose: "kot", printer: { ...billing, name: "Kitchen" }, setPrinter: () => {}, canManage: true, notify: () => {} });
  await nodes(tree).find((node) => node.type === "button" && label(node) === "Test KOT").props.onClick();
  assert.equal(printed[0].printerName, "Kitchen");
  assert.equal(printed[0].isTest, true);
  assert.ok(!label(tree).includes("Auto print customer bill"));
});

test("Android billing setup enables a cut-aware RawBT test and keeps the cutter preference", async () => {
  let printer = { ...defaultBillingPrinter, type: "Android / RawBT", name: "Essae PR-55" };
  const requests = [];
  const context = vm.createContext({
    React, ...printerIcons, RawBtPrintDialog: () => null, useEffect: () => {}, useRef: (value) => ({ current: value }),
    useState: (value) => [value, (next) => requests.push(next)], printerChoices: [],
    billingPrintOptions, isAndroidPrintingDevice: () => true,
  });
  vm.runInContext(setupCode, context);
  const render = () => context.PrinterConnectionSetup({ purpose: "billing", printer, setPrinter: (update) => { printer = update(printer); }, canManage: true, notify: () => {} });
  const button = (text) => nodes(render()).find((node) => node.type === "button" && label(node) === text);
  await button("Use RawBT").props.onClick();
  assert.equal(printer.enabled, true);
  assert.equal(printer.status, "Ready in RawBT");
  await button("Test bill").props.onClick();
  assert.equal(requests[0].selector, ".billing-test-receipt");
  assert.equal(requests[0].autoCut, true);
  const cutToggle = nodes(render()).find((node) => node.type === "input" && node.props.type === "checkbox");
  cutToggle.props.onChange({ target: { checked: false } });
  await button("Test bill").props.onClick();
  assert.equal(requests[1].autoCut, false);
});
