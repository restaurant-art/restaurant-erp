import test from "node:test";
import assert from "node:assert/strict";
import { billVoidTarget, createVoidApproval, showVoidApprovalDialog } from "./void-approval.js";

const id = "11111111-1111-4111-8111-111111111111";
function harness(options = {}) {
  let state = null;
  const calls = [], errors = [], applied = [];
  const { onChange: observeChange, ...gateOptions } = options;
  const gate = createVoidApproval({ storeId: "store-1", onChange: (value) => { state = value; },
    onError: (value) => errors.push(value), request: async (path, options) => {
      calls.push({ path, body: JSON.parse(options.body) });
      if (path.endsWith("request")) return { challengeId: id, maskedPhone: "+91 ••••••4321" };
      if (JSON.parse(options.body).code !== "123456") throw new Error("Incorrect code.");
      return { approvalToken: id };
    }, ...gateOptions, onChange: (value) => { state = value; observeChange?.(value); } });
  return { gate, calls, errors, applied, action: (token) => applied.push(token), get state() { return state; } };
}

test("a void waits for the correct code and runs only once", async () => {
  const h = harness();
  await h.gate.run(h.action, "Cancel one tea from ORD-1");
  assert.equal(h.state.phase, "waiting");
  assert.equal(h.state.summary, "Cancel one tea from ORD-1");
  assert.deepEqual(h.applied, []);
  await h.gate.verify("000000");
  assert.equal(h.state.phase, "waiting");
  assert.match(h.state.error, /Incorrect/);
  assert.deepEqual(h.applied, []);
  await Promise.all([h.gate.verify("123456"), h.gate.verify("123456")]);
  assert.deepEqual(h.applied, [id]);
  assert.equal(h.state, null);
  await h.gate.verify("123456");
  assert.deepEqual(h.applied, [id]);
  assert.ok(h.calls.every(({ body }) => body.storeId === "store-1" && body.action === "pos_item_delete"));
});

test("only an explicit server Off response permits deletion without a code", async () => {
  let calls = 0;
  let bypasses = 0;
  const phases = [];
  const h = harness({ request: async () => { calls++; return { otpRequired: false }; },
    onBypass: () => { bypasses++; }, onChange: (value) => { phases.push(value?.phase || null); } });
  await h.gate.run(h.action);
  assert.equal(calls, 1);
  assert.equal(bypasses, 1);
  assert.deepEqual(phases, ["checking", "applying", null]);
  assert.equal(h.applied.length, 1);
  assert.equal(h.state, null);
});

test("the first policy check and an OTP-off deletion do not flash an OTP dialog", () => {
  assert.equal(showVoidApprovalDialog({ phase: "checking", challengeId: "" }), false);
  assert.equal(showVoidApprovalDialog({ phase: "applying", challengeId: "" }), false);
  assert.equal(showVoidApprovalDialog({ phase: "waiting", challengeId: id }), true);
  assert.equal(showVoidApprovalDialog({ phase: "error", error: "Meta unavailable" }), true);
});

test("a draft save failure stays visible and retries before requesting a code", async () => {
  const h = harness();
  let attempts = 0;
  await h.gate.run(h.action, "Remove item", undefined, { prepare: async () => {
    if (++attempts === 1) throw new Error("Saved bill change needs WhatsApp approval before sync.");
  } });
  assert.equal(h.state.phase, "error");
  assert.match(h.state.error, /Saved bill change needs WhatsApp approval before sync/);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.applied, []);
  await h.gate.resend();
  assert.equal(attempts, 2);
  assert.equal(h.state.phase, "waiting");
  assert.equal(h.calls.length, 1);
});

test("missing provider, rejected access and offline requests leave the bill unchanged", async () => {
  for (const status of [503, 403, 400, 502, 429, 0]) {
    const h = harness({ request: async () => { throw Object.assign(new Error("Delivery unavailable"), { status }); } });
    await h.gate.run(h.action);
    assert.equal(h.state.phase, "error");
    assert.equal(h.state.challengeId, "");
    assert.deepEqual(h.applied, []);
    assert.match(h.state.error, /Delivery unavailable.*not been changed/);
    h.gate.cancel();
    assert.equal(h.state, null);
  }
});

test("malformed success responses never approve a void", async () => {
  for (const response of [undefined, {}, { otpRequired: "false" }, { challengeId: "invalid" }]) {
    const h = harness({ request: async () => response });
    await h.gate.run(h.action);
    assert.equal(h.state.phase, "error");
    assert.deepEqual(h.applied, []);
  }
  const h = harness({ request: async (path) => path.endsWith("request") ? { challengeId: id } : {} });
  await h.gate.run(h.action);
  await h.gate.verify("123456");
  assert.match(h.state.error, /did not approve/);
  assert.deepEqual(h.applied, []);
});

test("cancelling or leaving a branch ignores a late server response", async () => {
  for (const stop of ["cancel", "dispose"]) {
    let finish;
    const h = harness({ request: () => new Promise((resolve) => { finish = resolve; }) });
    const pending = h.gate.run(h.action);
    h.gate[stop]();
    finish({ otpRequired: false });
    await pending;
    assert.deepEqual(h.applied, []);
  }
});

test("a second void cannot replace the action awaiting approval", async () => {
  const h = harness();
  await h.gate.run(h.action, "First action");
  await h.gate.run(() => assert.fail("Second action must not run"), "Second action");
  assert.equal(h.state.summary, "First action");
  assert.equal(h.calls.length, 1);
  assert.match(h.errors[0], /pending OTP/);
  h.gate.cancel();
  await h.gate.verify("123456");
  assert.deepEqual(h.applied, []);
});

test("resending replaces the challenge, and failed resends require retry", async () => {
  let attempt = 0;
  const h = harness({ request: async () => {
    if (++attempt === 2) throw new Error("Please wait one minute");
    return { challengeId: id, maskedPhone: "4321" };
  } });
  await h.gate.run(h.action);
  await h.gate.resend();
  assert.equal(h.state.phase, "error");
  assert.equal(h.state.challengeId, "");
  await h.gate.resend();
  assert.equal(h.state.phase, "waiting");
  assert.deepEqual(h.applied, []);
});

test("the dialog stays busy until an approved asynchronous cancellation completes", async () => {
  let finish;
  const h = harness();
  await h.gate.run(() => new Promise((resolve) => { finish = resolve; }));
  const verifying = h.gate.verify("123456");
  await Promise.resolve();
  assert.equal(h.state.phase, "applying");
  h.gate.cancel();
  assert.equal(h.state.phase, "applying");
  finish();
  await verifying;
  assert.equal(h.state, null);
});

test("a changed bill reports an error instead of silently applying the old action", async () => {
  const h = harness();
  await h.gate.run(() => { throw new Error("Bill changed. Reopen it."); });
  await h.gate.verify("123456");
  assert.equal(h.state, null);
  assert.match(h.errors[0], /Bill changed/);
});

test("isolated training does not request a real OTP", async () => {
  const h = harness({ training: true });
  await h.gate.run(h.action);
  assert.equal(h.calls.length, 0);
  assert.equal(h.applied.length, 1);
});

test("request, verification and resend retain the exact original bill target", async () => {
  const h = harness();
  const before = { id: "bill-1", items: [{ lineId: "tea-less-sugar", id: "tea", qty: 2 }, { id: "bun", qty: 1 }] };
  const target = billVoidTarget(before, { items: [{ lineId: "tea-less-sugar", id: "tea", qty: 1 }, { id: "bun", qty: 1 }] });
  const expected = structuredClone(target);
  await h.gate.run(h.action, "Cancel one tea", target);
  target.after[0].qty = "0";
  await h.gate.resend();
  await h.gate.verify("123456");
  assert.equal(h.calls.length, 3);
  for (const call of h.calls) assert.deepEqual(call.body.target, expected);
  assert.deepEqual(expected.before, [{ key: "tea-less-sugar", qty: "2" }, { key: "bun::", qty: "1" }]);
  assert.equal(expected.cancelBill, false);
  assert.deepEqual(h.applied, [id]);
});

test("full bill cancellation binds its ID and all original quantities", () => {
  const target = billVoidTarget({ id: "bill-2", items: [{ id: 7, qty: 1.5 }, { lineId: "", sku: "10042", qty: 2 }] }, null);
  assert.deepEqual(target, { billId: "bill-2", before: [{ key: "7::", qty: "1.5" }, { key: "10042::", qty: "2" }], after: [], cancelBill: true });
});

test("the approval dialog preserves the server's exact template readiness failure", async () => {
  const h = harness({ request: async () => { throw Object.assign(new Error("Authentication template uvpro_delete_otp is pending Meta review."), { status: 503 }); } });
  await h.gate.run(h.action);
  assert.match(h.state.error, /uvpro_delete_otp is pending Meta review.*bill has not been changed/);
  assert.deepEqual(h.applied, []);
});

test("legacy POS variants with the same product id keep independent approval quantities", () => {
  const before = { id: "bill-3", items: [{ id: "rice", name: "Rice KG", qty: 2 }, { id: "rice", name: "Rice Box", qty: 1 }] };
  const after = { items: [{ id: "rice", name: "Rice KG", qty: 1 }, { id: "rice", name: "Rice Box", qty: 2 }] };
  const target = billVoidTarget(before, after);
  assert.deepEqual(target.before, [{ key: "rice::rice kg", qty: "2" }, { key: "rice::rice box", qty: "1" }]);
  assert.deepEqual(target.after, [{ key: "rice::rice kg", qty: "1" }, { key: "rice::rice box", qty: "2" }]);
});
