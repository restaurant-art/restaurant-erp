import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { transformWithEsbuild } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const source = readFileSync(new URL("./whatsapp-activity.jsx", import.meta.url), "utf8");
const { code } = await transformWithEsbuild(source, "whatsapp-activity.jsx", { loader: "jsx", format: "cjs" });
const componentModule = { exports: {} };
new Function("require", "module", "exports", code)(createRequire(import.meta.url), componentModule, componentModule.exports);
const { BusinessAppActivity, BusinessAppMessage } = componentModule.exports;
const renderMessage = (message) => renderToStaticMarkup(React.createElement(BusinessAppMessage, { message }));

test("revoked messages never render text, captions, filenames or links even if the response contains them", () => {
  const html = renderMessage({ revoked: true, type: "image", text: "secret body", caption: "secret caption", filename: "secret-file.pdf", source: "echo", timestamp: 1700000000 });
  assert.match(html, /Message deleted in WhatsApp/);
  assert.doesNotMatch(html, /secret|<img|<a\s/);
});

test("renders message strings as text and offers no attachment download or message composer", () => {
  const html = renderMessage({ type: "image", text: '<script>alert("x")</script>', caption: "<img src=x onerror=alert(1)>", filename: "receipt.pdf", source: "history", direction: "outbound", timestamp: 1700000000, edited: true });
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img/);
  assert.match(html, /Shared history · Sent/);
  assert.match(html, /Edited in WhatsApp/);
  assert.match(html, /view in WhatsApp Business/);
  assert.doesNotMatch(html, /<script|<img|<a\s|<form|<textarea/);
});

test("disabled coexistence shows a truthful status and cannot load activity", () => {
  const html = renderToStaticMarkup(React.createElement(BusinessAppActivity, {
    storeId: "store-a", coexistence: { mode: "business_app", state: "disabled", contactsState: "accepted", historyState: "declined", historyImportAllowed: false, actionRequired: "coex_not_enabled" },
    request() { throw new Error("Rendering must not request data"); },
  }));
  assert.match(html, /Not enabled/);
  assert.match(html, /Requested — awaiting updates/);
  assert.match(html, /History sharing declined/);
  assert.match(html, /Not allowed in UVPRO/);
  assert.match(html, /disabled=""/);
  assert.doesNotMatch(html, /<form|<textarea|<input/);
});
