import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithEsbuild } from "vite";
import { receiptLineAmounts } from "./receipt-offers.js";
import { resolvePosItemMrp } from "./pos-item-mrp.js";
import { buildQzReceiptHtml, receiptDetailRows, receiptFontSize, receiptPaperWidth, receiptTaxBreakup } from "./receipt-printing.js";
import { buildRasterReceiptJob, printerBytesToBase64 } from "./escpos-raster.js";

const source = readFileSync(new URL("../main.jsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./receipt-printing.css", import.meta.url), "utf8");
const functionSource = (name) => {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf("\nfunction ", start + 1);
  return source.slice(start, end);
};
const context = vm.createContext({ React, Intl, Date, Number, receiptLineAmounts, resolvePosItemMrp,
  receiptDetailRows, receiptTaxBreakup, uvproLogoPath: "/assets/uvpro-logo.png" });
vm.runInContext(source.slice(source.indexOf("const defaultBillTemplate ="), source.indexOf("const defaultKotPrinter =")), context);
for (const name of ["formatMoney", "formatPreciseMoney", "formatPosSearchPrice", "formatDateTime"]) vm.runInContext(functionSource(name), context);
const { code } = await transformWithEsbuild(source.slice(source.indexOf("function BillReceiptHeader("), source.indexOf("\nfunction POS(")), "receipt.jsx", { loader: "jsx", jsx: "transform" });
vm.runInContext(code, context);
const template = vm.runInContext("({ ...defaultBillTemplate })", context);
const bill = {
  orderNumber: "ORD-017961", createdAt: "2026-11-20T06:43:00Z", orderType: "Dine-in", pricingMode: "Retail", payment: "Cash",
  items: [{ name: "Sugar", qty: 1, price: 44.1, mrp: 60 }], subtotal: 44.1, discount: 0,
  taxInclusive: true, cgst: 1.05, sgst: 1.05, tax: 2.1, roundOff: -0.1, total: 44, itemCount: 1,
};
const renderReceipt = (record = bill, settings = template, extra = {}) => renderToStaticMarkup(React.createElement(context.BillReceiptDocument, { bill: record, billTemplate: settings, ...extra }));

test("the shared receipt retains the recorded sale, paise, MRP, date and rounding", () => {
  const receipt = renderReceipt();
  for (const text of ["ORD-017961", "20 Nov 2026", "Price type", "Retail", "1 x Sugar", "MRP ₹60 each", "₹44.10", "CGST included", "₹1.05", "SGST included", "-₹0.10", "₹44.00"]) assert.ok(receipt.includes(text), text);
  assert.deepEqual(bill.items[0], { name: "Sugar", qty: 1, price: 44.1, mrp: 60 });
});

test("receipt visibility controls apply to saved bills and payment/customer controls remain independent", () => {
  const record = { ...bill, customerName: "Sample customer", customerMobile: "9000000000", customerLocation: "Front desk", payment: "Split", splitPayments: [{ method: "Cash", amount: 20 }, { method: "UPI", amount: 24 }] };
  const withoutOrder = renderReceipt(record, { ...template, showOrderInfo: false });
  assert.ok(!withoutOrder.includes("ORD-017961"));
  assert.ok(withoutOrder.includes("Sample customer") && withoutOrder.includes("Split"));
  const hiddenSections = renderReceipt(record, { ...template, showCustomer: false, showPayment: false, showTaxBreakup: false, showItemCount: false, showLogo: false, showTerms: false });
  for (const text of ["Sample customer", "9000000000", "Front desk", "Split", "CGST", "SGST", "receipt-split", "bill-terms", "<img"]) assert.ok(!hiddenSections.includes(text), text);
  assert.ok(hiddenSections.includes("₹44.00"));
});

test("receipt keeps recorded offers and wallet entries while safely escaping text", () => {
  const receipt = renderReceipt({ ...bill, customerName: '<script>alert("bad")</script>', lineDiscounts: [4.1], discount: 4.1,
    appliedOffer: { name: "Offer & save", amount: 4.1 }, walletRedemption: 10.25, walletChangeCredit: 2.5,
    items: [{ ...bill.items[0], name: "Sugar <special> & rice" }] });
  assert.ok(receipt.includes("Offer &amp; save"));
  assert.ok(receipt.includes("Sugar &lt;special&gt; &amp; rice"));
  assert.ok(!receipt.includes("<script>"));
  assert.ok(receipt.includes("₹40") && receipt.includes("Offer saving ₹4.10"));
  assert.ok(receipt.includes("Customer wallet used") && receipt.includes("-₹10.25"));
  assert.ok(receipt.includes("Change added to wallet") && receipt.includes("₹2.50"));
});

test("QZ document uses the selected font and paper with isolated receipt styles", () => {
  const markup = renderReceipt(bill, { ...template, fontSize: 19, printerSize: "58mm" });
  const html = buildQzReceiptHtml({ markup, css, paper: "58mm", fontSize: "19px", baseUrl: 'https://www.uvpro.in/?a=1&b="2"' });
  assert.ok(html.includes(markup));
  assert.ok(html.includes("font-size:19px!important") && html.includes("width:54mm!important"));
  assert.ok(!html.includes(".pos-page") && !html.includes("body.printing-history-bill"));
  assert.ok(html.includes("&amp;b="));
  assert.equal(receiptFontSize("Normal"), 13);
  assert.equal(receiptFontSize(99), 22);
  assert.equal(receiptFontSize(3), 10);
  assert.equal(receiptFontSize("invalid"), 13);
  assert.equal(receiptPaperWidth("80mm"), 72);
  assert.throws(() => buildQzReceiptHtml({ markup, css, baseUrl: "javascript:alert(1)" }), /Invalid receipt/);
});

test("fallback display tax retains paise and never replaces saved CGST/SGST", () => {
  assert.deepEqual(receiptTaxBreakup({ tax: 2.1 }), { cgst: 1.05, sgst: 1.05 });
  assert.deepEqual(receiptTaxBreakup({ tax: 2.11 }), { cgst: 1.06, sgst: 1.05 });
  assert.deepEqual(receiptTaxBreakup({ tax: 2.1, cgst: 0, sgst: 2.1 }), { cgst: 0, sgst: 2.1 });
});

test("QZ sends one unscaled receipt and preserves the pre-send cancellation guard", async () => {
  const printed = [];
  const clone = { removeAttribute() {}, classList: { add() {} }, querySelectorAll: () => [], outerHTML: renderReceipt() };
  const document = { querySelector: () => ({ dataset: { receiptFontSize: "17" }, style: { getPropertyValue: () => "17px" }, cloneNode: () => clone }) };
  Object.defineProperty(document, "styleSheets", { get: () => assert.fail("QZ must not copy the app stylesheet") });
  const runtime = vm.createContext({ document, URL, receiptFontSize, receiptPaperWidth, buildQzReceiptHtml, receiptPrintCss: css,
    configureQzSecurity: async () => {}, window: { location: { href: "https://www.uvpro.in/" } },
    qz: { websocket: { isActive: () => true }, printers: { find: async () => ["Essae PR-55"] }, configs: { create: (name, settings) => ({ name, settings }) }, print: async (config, data) => printed.push({ config, data }) } });
  const start = source.indexOf("async function printReceiptWithQz(");
  vm.runInContext(source.slice(start, source.indexOf("\nconst offerWeekdays", start)), runtime);
  await runtime.printReceiptWithQz({ printerName: "Essae PR-55", paper: "80mm", copies: 1, selector: ".completed-print-receipt" });
  assert.equal(printed.length, 1);
  assert.equal(printed[0].config.settings.scaleContent, false);
  assert.equal(printed[0].config.settings.copies, 1);
  assert.equal(printed[0].data[0].options.pageWidth, 72 / 25.4);
  assert.ok(printed[0].data[0].data.includes("font-size:17px!important"));
  assert.equal(await runtime.printReceiptWithQz({ printerName: "Essae PR-55", paper: "80mm", selector: "receipt", beforeSend: async () => false }), false);
  assert.equal(printed.length, 1);
  runtime.qz.printers.find = async () => ["Barcode Label Printer"];
  await assert.rejects(runtime.printReceiptWithQz({ printerName: "Essae PR-55", paper: "80mm", selector: "receipt" }), /Billing printer.*not installed/);
  assert.equal(printed.length, 1);
});

for (const autoCut of [true, false]) {
  test(`table receipt sends a single raw QZ job with auto cut ${autoCut ? "on" : "off"} and no duplicate copies`, async () => {
    const printed = [], prepared = [];
    const pixels = { width: 576, height: 1, data: new Uint8ClampedArray(576 * 4).fill(255) };
    const runtime = vm.createContext({ document: { querySelector: () => ({}) },
      configureQzSecurity: async () => {}, printerBytesToBase64,
      prepareRasterReceipt: async (options) => { prepared.push(options); return buildRasterReceiptJob(pixels, options); },
      qz: { websocket: { isActive: () => true }, printers: { find: async () => ["Essae PR-55"] }, configs: { create: (name, settings) => ({ name, settings }) }, print: async (config, data) => printed.push({ config, data }) },
    });
    const start = source.indexOf("async function printReceiptWithQz(");
    vm.runInContext(source.slice(start, source.indexOf("\nconst offerWeekdays", start)), runtime);
    const request = { printerName: "Essae PR-55", paper: "80mm", copies: 2, selector: ".table-bill-print-receipt", autoCut };
    await runtime.printReceiptWithQz(request);
    assert.equal(printed.length, 1);
    assert.equal(printed[0].config.settings.copies, 1, "Copies are already in the receipt bytes");
    assert.equal(prepared[0].selector, ".table-bill-print-receipt");
    const [job] = printed[0].data;
    assert.equal(job.type, "raw");
    assert.equal(job.format, "command");
    assert.equal(job.flavor, "base64");
    const bytes = new Uint8Array(Buffer.from(job.data, "base64"));
    assert.deepEqual(bytes, buildRasterReceiptJob(pixels, { paper: "80mm", copies: 2, autoCut }));
    assert.deepEqual([...bytes.slice(autoCut ? -6 : -3)], autoCut ? [27, 100, 4, 29, 86, 1] : [27, 100, 4]);
    assert.equal(await runtime.printReceiptWithQz({ ...request, beforeSend: async () => false }), false);
    assert.equal(printed.length, 1, "The cancellation guard also protects cutter jobs");
    runtime.prepareRasterReceipt = async () => { throw new Error("Logo not ready"); };
    await assert.rejects(runtime.printReceiptWithQz(request), /Logo not ready/);
    assert.equal(printed.length, 1, "Never cut or send a partial job after capture failure");
  });
}
