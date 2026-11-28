import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";
import * as customerHelpers from "./pos-customer.js";
import { receiptChoiceForCustomer } from "./whatsapp-billing.js";

const source = readFileSync(new URL("./pos-bill-customer.jsx", import.meta.url), "utf8");
const { code } = await transformWithEsbuild(source.replace(/^import .*;\r?$/gm, "").replace("export function", "function"), "pos-bill-customer.jsx", { loader: "jsx", jsx: "transform" });
const nodes = (tree) => !tree || typeof tree !== "object" ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.children)];
const text = (tree) => typeof tree === "string" || typeof tree === "number" ? String(tree) : Array.isArray(tree) ? tree.map(text).join("") : text(tree?.children || []);

function customerField(customers = []) {
  const hooks = [];
  let cursor = 0;
  let selected = { name: "", mobile: "", location: "" };
  let requested = false;
  const components = Object.fromEntries([...source.matchAll(/<([A-Z][A-Za-z0-9]*)/g)].map((match) => [match[1], () => null]));
  const context = vm.createContext({
    ...components, ...customerHelpers,
    React: { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: "fragment" },
    useId: () => "customer", useRef: (initial) => {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { current: initial };
      return hooks[index];
    },
    useState: (initial) => {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = initial;
      return [hooks[index], (value) => { hooks[index] = typeof value === "function" ? value(hooks[index]) : value; }];
    },
    walletDepositAllocation: () => ({}),
  });
  vm.runInContext(code, context);
  const render = () => {
    cursor = 0;
    return context.PosBillCustomer({ ...selected, customers, whatsappBilling: true, onChange: (next) => {
      requested = receiptChoiceForCustomer({ previousMobile: selected.mobile, mobile: next.mobile, requested });
      selected = JSON.parse(JSON.stringify(next));
    } });
  };
  const input = () => nodes(render()).find((node) => node.type === "input" && node.props.type === "search");
  return { render, input, type: (value) => input().props.onChange({ target: { value } }), get selected() { return selected; }, get requested() { return requested; }, optOut: () => { requested = false; } };
}

test("typing a valid bill number attaches it before checkout receives focus", () => {
  const field = customerField();
  field.type("7510322280");
  assert.equal(field.selected.mobile, "7510322280");
  assert.equal(field.requested, true);
  assert.equal(field.input().props.value, "7510322280");
  field.optOut();
  field.input().props.onBlur({ relatedTarget: null });
  assert.equal(field.requested, false, "leaving the same number preserves the explicit opt-out");
  assert.equal(field.input().props.value, "");
});

test("a typed saved number attaches that customer's details; incomplete text does not attach", () => {
  const field = customerField([{ id: "customer-1", name: "Customer One", mobile: "7510322280", location: "Town" }]);
  field.type("75103");
  assert.equal(field.selected.mobile, "");
  assert.equal(field.requested, false);
  field.type("+91 75103 22280");
  assert.deepEqual(field.selected, { name: "Customer One", mobile: "7510322280", location: "Town" });
  assert.equal(field.requested, true);
});

test("touching an inline result retains focus until the intended customer is selected", () => {
  const field = customerField([{ id: "customer-1", name: "Customer One", mobile: "7510322280" }]);
  field.type("Customer One");
  const results = nodes(field.render()).find((node) => node.props.className === "pos-customer-inline-results");
  let prevented = false;
  results.props.onPointerDown({ target: { closest: () => ({}) }, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  const choice = nodes(results).find((node) => node.type === "button" && text(node).includes("Customer One"));
  choice.props.onClick();
  assert.equal(field.selected.mobile, "7510322280");
  assert.equal(field.selected.name, "Customer One");
  assert.equal(field.requested, true);
});

test("an invalid edit cannot leave a previous partial number enabled for WhatsApp", () => {
  const field = customerField();
  field.type("7510322280");
  field.type("75103222801");
  assert.equal(field.selected.mobile, "");
  assert.equal(field.requested, false);
  field.type("7510322280");
  field.input().props.onBlur({ relatedTarget: null });
  field.type("Customer search");
  assert.equal(field.selected.mobile, "7510322280", "a later name search preserves the confirmed bill customer");
});
