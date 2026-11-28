import test from "node:test";
import assert from "node:assert/strict";
import { holdPosDraft, posDraftBillId, resumePosDraft } from "./pos-drafts.js";

const owner = "restaurant:cashier";
const draft = (number, extra = {}) => ({ id: `random-${number}`, orderNumber: number, orderCreatedAt: "2026-11-26T10:15:00.000Z",
  items: [{ id: "tea", name: "Tea", qty: 2 }], ...extra });

test("draft approval identity survives autosave ids and distinguishes reused order numbers", () => {
  const bill = draft("ORD-100");
  assert.equal(posDraftBillId(bill.orderNumber, bill.orderCreatedAt), "draft:ORD-100:2026-11-26T10:15:00.000Z");
  assert.equal(posDraftBillId(bill.orderNumber, new Date(bill.orderCreatedAt)), posDraftBillId(bill.orderNumber, bill.orderCreatedAt));
  assert.notEqual(posDraftBillId(bill.orderNumber, bill.orderCreatedAt), posDraftBillId(bill.orderNumber, "2026-11-26T11:15:00.000Z"));
});

test("holding a bill moves all items from active into held in one snapshot", () => {
  const current = draft("ORD-100"), other = draft("ORD-101");
  const state = { [owner]: { active: current, held: [other] }, "restaurant:other": { active: draft("ORD-200") } };
  const held = holdPosDraft(state, owner, { ...current, id: "new-autosave-id" });
  assert.equal(held[owner].active, null);
  assert.equal(held[owner].held.length, 2);
  assert.deepEqual(held[owner].held[0].items, current.items);
  assert.equal(held[owner].held[0].status, "held");
  assert.equal(held["restaurant:other"], state["restaurant:other"]);
  assert.equal(state[owner].active, current);
});

test("resuming a held bill atomically parks the original active bill without losing either", () => {
  const active = draft("ORD-100"), held = draft("ORD-101"), older = draft("ORD-102");
  const state = { [owner]: { active, held: [held, older] } };
  const resumed = resumePosDraft(state, owner, held, { ...active, id: "another-autosave-id" });
  assert.equal(resumed[owner].active.orderNumber, "ORD-101");
  assert.equal(resumed[owner].active.status, "active");
  assert.deepEqual(resumed[owner].held.map((entry) => entry.orderNumber), ["ORD-100", "ORD-102"]);
  assert.equal(new Set([resumed[owner].active, ...resumed[owner].held].map((entry) => posDraftBillId(entry.orderNumber, entry.orderCreatedAt))).size, 3);
});

test("resuming the same stable bill cannot duplicate it under regenerated draft ids", () => {
  const current = draft("ORD-100");
  const state = { [owner]: { active: current, held: [{ ...current, id: "old-held-id" }] } };
  const next = resumePosDraft(state, owner, state[owner].held[0], { ...current, id: "new-current-id" });
  assert.equal(next[owner].held.length, 0);
  assert.equal(next[owner].active.orderNumber, "ORD-100");
});
