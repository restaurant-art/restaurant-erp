import test from "node:test";
import assert from "node:assert/strict";
import { submitPurchaseReturn } from "./purchase-return-submit.js";
import { createProductionTransport } from "./production-transport.js";

const attempt = (quantity) => ({ sourceId: "RET-1", payload: { source: "RET-1", quantity } });
function fixture() {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  const calls = [], posted = new Map();
  let stock = 28, remaining = 10, lost = false;
  const transport = createProductionTransport({ storage, send: async (_, __, data, key) => {
    calls.push(data.quantity);
    if (posted.has(key)) return posted.get(key);
    if (data.quantity > remaining) throw Object.assign(new Error("Exceeds remaining invoice quantity"), { status: 400, returnRejected: true });
    stock -= data.quantity;
    remaining -= data.quantity;
    const result = { quantity: data.quantity };
    posted.set(key, result);
    if (lost) { lost = false; throw new Error("Response lost"); }
    return result;
  } });
  return { calls, stock: () => stock, remaining: () => remaining, loseResponse: () => { lost = true; },
    send: (data) => transport.execute("branch", "purchase_return", data, data.source) };
}

test("saved rejected 20 is replaced by corrected 9 in one submit and deducts stock once", async () => {
  const f = fixture();
  let saved = attempt(20);
  const result = await submitPurchaseReturn({ previous: saved, current: attempt(9), send: f.send, retain: (value) => { saved = value; } });
  assert.deepEqual(f.calls, [20, 9]);
  assert.equal(result.quantity, 9);
  assert.equal(f.stock(), 19);
  assert.equal(f.remaining(), 1);
  assert.equal(saved, null);
});

test("normal validation failure clears saved request; next corrected submission posts immediately", async () => {
  const f = fixture(); let saved;
  const submit = (quantity) => submitPurchaseReturn({ previous: saved, current: attempt(quantity), send: f.send, retain: (value) => { saved = value; } });
  await assert.rejects(submit(20), /Exceeds/);
  assert.equal(saved, null);
  assert.equal(f.stock(), 28);
  await submit(9);
  assert.deepEqual(f.calls, [20, 9]);
  assert.equal(f.stock(), 19);
});

test("lost acknowledgement recovers original return without posting edited quantity twice", async () => {
  const f = fixture(); let saved;
  const submit = (quantity) => submitPurchaseReturn({ previous: saved, current: attempt(quantity), send: f.send, retain: (value) => { saved = value; } });
  f.loseResponse();
  await assert.rejects(submit(9), /Response lost/);
  assert.equal(saved.payload.quantity, 9);
  const result = await submit(8);
  assert.equal(result.quantity, 9);
  assert.deepEqual(f.calls, [9, 9]);
  assert.equal(f.stock(), 19);
  assert.equal(saved, null);
});

test("uncertain server or conflict failure never replaces retained request", async () => {
  for (const status of [409, 500, undefined]) {
    let saved = attempt(20), calls = 0;
    await assert.rejects(submitPurchaseReturn({ previous: saved, current: attempt(9),
      send: async () => { calls++; throw Object.assign(new Error("Unavailable"), { status }); },
      retain: (value) => { saved = value; } }));
    assert.equal(calls, 1);
    assert.equal(saved.payload.quantity, 20);
  }
});

test("invalid correction is rejected without changing stock or keeping a stale request", async () => {
  const f = fixture(); let saved = attempt(20);
  await assert.rejects(submitPurchaseReturn({ previous: saved, current: attempt(11), send: f.send, retain: (value) => { saved = value; } }), /Exceeds/);
  assert.deepEqual(f.calls, [20, 11]);
  assert.equal(f.stock(), 28);
  assert.equal(saved, null);
});
