import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { transformWithEsbuild } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const source = readFileSync(new URL("./kitchen-start.jsx", import.meta.url), "utf8");
const { code } = await transformWithEsbuild(source, "kitchen-start.jsx", { loader: "jsx", format: "cjs" });
const component = { exports: {} };
const require = createRequire(import.meta.url);
new Function("require", "module", "exports", code)((name) => name === "./production-api.js" ? { setupKitchen: () => {} } : require(name), component, component.exports);
const render = (data, onOpenKitchen) => renderToStaticMarkup(React.createElement(component.exports.KitchenStart, { data, storeId: "TEST", reload: () => {}, onOpenKitchen }));

test("selected store offers direct kitchen setup without a branch selector", () => {
  const html = render({ branches: [{ id: 1, restaurant__name: "Other", name: "Other branch" }], store: { name: "test", branch: "testt" }, canSetupFromDirectory: true });
  assert.match(html, /Open this branch’s kitchen/);
  assert.match(html, /test \/ testt/);
  assert.ok(!html.includes("<select"));
  assert.ok(!html.includes("Link an existing branch"));
});
test("saved kitchen is accessible without attaching it to the current branch", () => {
  const html = render({ branches: [], availableKitchens: [{ storeId: "SAVED", name: "Production Lab", branch: "Demo Kitchen" }] }, () => {});
  assert.match(html, /Production Lab/);
  assert.match(html, /Open Kitchen Operations/);
  assert.ok(!html.includes("Open this branch’s kitchen"));
});
test("unassigned user gets a useful message without a broken setup form", () => {
  const html = render({ branches: [], canSetupFromDirectory: false });
  assert.match(html, /Ask a Super Admin/);
  assert.ok(!html.includes("<form"));
});
