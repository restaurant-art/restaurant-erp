import test from "node:test";
import assert from "node:assert/strict";
import { filterGateVisits, gateEntryPayload, gateExitPayload, gateStatus } from "./gate-pass.js";

const entry = { vehicle_number: "kl 01 ab-1234", vehicle_type: "Truck", driver_name: " Driver ", purpose: "Purchase Delivery" };
test("vehicle entry normalizes registration and preserves optional bills without inventing quantities", () => {
  const payload = gateEntryPayload({ ...entry, bills: [{ number: " INV-1 ", amount: "123.45" }, { number: "INV-2" }] }, "A");
  assert.equal(payload.vehicle_number, "KL01AB1234");
  assert.equal(payload.driver_name, "Driver");
  assert.equal(payload.quantity, null);
  assert.deepEqual(payload.bills, [{ number: "INV-1", bill_date: null, amount: "123.45" }, { number: "INV-2", bill_date: null, amount: null }]);
  assert.throws(() => gateEntryPayload({ ...entry, quantity: "-1" }, "A"), /Quantity/);
  assert.throws(() => gateEntryPayload({ ...entry, driver_name: " " }, "A"), /driver/);
  assert.throws(() => gateEntryPayload({ ...entry, bills: [{ number: "I1", amount: "1.001" }] }, "A"), /Bill amount/);
});
test("dispatch requires a document and waste exits require full disposal details", () => {
  assert.throws(() => gateExitPayload({ purpose: "Goods Dispatch" }, "A"), /reference/);
  assert.throws(() => gateExitPayload({ purpose: "Waste Disposal", material: "Plastic", quantity: "2" }, "A"), /destination/);
  const waste = { purpose: "Scrap Sale", material: "Plastic", quantity: "2.125", unit: "kg", destination: "Recycler", waste_type: "Plastic" };
  assert.throws(() => gateExitPayload(waste, "A"), /sale amount/);
  assert.equal(gateExitPayload({ ...waste, amount: "0" }, "A").amount, "0");
  assert.equal(gateExitPayload({ purpose: "Empty Vehicle" }, "A").quantity, null);
});
test("register search matches formatted vehicle numbers, bills and drivers with newest entries first", () => {
  const records = [{ id: "old", vehicle_number: "KL01AB1234", entered_at: "2026-12-04T10:00:00Z", status: "INSIDE", driver_name: "Asha" },
    { id: "new", vehicle_number: "KL02XY1234", entered_at: "2026-12-05T10:00:00Z", status: "EXITED", bills: [{ number: "INV-42" }] },
    { id: "pending", vehicle_number: "KL03AA1234", entered_at: "2026-12-05T11:00:00Z", status: "PENDING_APPROVAL", exit: { approved_at: null } }];
  assert.deepEqual(filterGateVisits(records).map((row) => row.id), ["pending", "new", "old"]);
  assert.deepEqual(filterGateVisits(records, "kl 01 ab 1234").map((row) => row.id), ["old"]);
  assert.equal(filterGateVisits(records, "INV-42")[0].id, "new");
  assert.equal(filterGateVisits(records, "asha")[0].id, "old");
  assert.deepEqual(filterGateVisits(records, "", "Inside").map((row) => row.id), ["pending", "old"]);
  assert.deepEqual(filterGateVisits(records, "", "Awaiting approval").map((row) => row.id), ["pending"]);
  assert.equal(filterGateVisits([{ ...records[2], exit: { approved_at: "2026-12-05T12:00:00Z" } }], "", "Awaiting approval").length, 0);
  assert.equal(gateStatus({ ...records[2], exit: { approved_at: "2026-12-05T12:00:00Z" } }), "Exit approved");
});
