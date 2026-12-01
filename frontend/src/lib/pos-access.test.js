import test from "node:test";
import assert from "node:assert/strict";
import { canCashierUseOpenShift, findOpenStoreShift, isCashierAssignedToPos, isPosShiftOvertime, isEligiblePosCashier, restorePosCashierSession, shiftPosType } from "./pos-access.js";

const branch = "STORE-001";
const cashier = { id: "cashier-1", role: "Cashier", status: "Active", storeId: branch };

test("cashier selection accepts active cashiers and active custom POS roles", () => {
  assert.equal(isEligiblePosCashier(cashier, [], branch), true);
  assert.equal(isEligiblePosCashier(
    { id: "host-1", role: "Counter_Host", status: "ACTIVE", storeId: branch },
    [{ name: "Counter Host", status: "Active", storeId: branch, modules: ["pos", "tables"] }],
    branch,
  ), true);
});

test("cashier selection excludes suspended staff, non-POS roles, and other branches", () => {
  assert.equal(isEligiblePosCashier({ ...cashier, status: "Suspended" }, [], branch), false);
  assert.equal(isEligiblePosCashier({ ...cashier, role: "Waiter" }, [], branch), false);
  assert.equal(isEligiblePosCashier({ ...cashier, storeId: "STORE-002" }, [], branch), false);
  assert.equal(isEligiblePosCashier(
    { ...cashier, role: "Supervisor" },
    [{ name: "Supervisor", status: "Inactive", storeId: branch, modules: ["pos"] }],
    branch,
  ), false);
});

test("assigned cashiers appear only in their POS and older unassigned cashiers remain available", () => {
  assert.equal(isCashierAssignedToPos({ ...cashier, posAssignment: "restaurant" }, "restaurant"), true);
  assert.equal(isCashierAssignedToPos({ ...cashier, posAssignment: "restaurant" }, "erp"), false);
  assert.equal(isCashierAssignedToPos({ ...cashier, posAssignment: "erp" }, "restaurant"), false);
  assert.equal(isCashierAssignedToPos({ ...cashier, posAssignment: "erp" }, "erp"), true);
  assert.equal(isCashierAssignedToPos(cashier, "restaurant"), true);
  assert.equal(isCashierAssignedToPos(cashier, "erp"), true);
});

test("an open shift is found independently of the selected cashier", () => {
  const shifts = [
    { id: "closed", cashierId: "cashier-0", closedAt: "2026-09-24T10:00:00.000Z" },
    { id: "open", cashierId: "cashier-1" },
  ];
  assert.equal(findOpenStoreShift(shifts)?.id, "open");
  assert.equal(findOpenStoreShift([]), null);
});

test("a legacy restaurant shift does not block a newly assigned ERP cashier", () => {
  const cashiers = [
    { id: "aswin", posAssignment: "restaurant" },
    { id: "ajmal", posAssignment: "erp" },
  ];
  const restaurantShift = { id: "restaurant-open", cashierId: "aswin", openedAt: "2026-11-28T11:25:00Z" };
  assert.equal(shiftPosType(restaurantShift, cashiers), "restaurant");
  assert.equal(findOpenStoreShift([restaurantShift].filter((shift) => shiftPosType(shift, cashiers) === "erp")), null);
  assert.equal(canCashierUseOpenShift(cashiers[1], null), true);
  const erpShift = { id: "erp-open", cashierId: "ajmal", posType: "erp" };
  assert.equal(shiftPosType(erpShift, cashiers), "erp");
  assert.equal(findOpenStoreShift([restaurantShift, erpShift].filter((shift) => shiftPosType(shift, cashiers) === "erp"))?.id, "erp-open");
});

test("only the cashier who owns an open shift can resume or open in that drawer", () => {
  const openShift = { id: "shift-1", cashierId: "cashier-1" };
  assert.equal(canCashierUseOpenShift(cashier, openShift), true);
  assert.equal(canCashierUseOpenShift({ ...cashier, id: "cashier-2" }, openShift), false);
  assert.equal(canCashierUseOpenShift(cashier, null), true);
  assert.equal(canCashierUseOpenShift(null, openShift), false);
});

test("a saved cashier session resumes until logout, but invalid cashiers are rejected", () => {
  const refreshedCashier = { ...cashier, name: "Updated cashier" };
  assert.deepEqual(restorePosCashierSession(cashier, [refreshedCashier]), refreshedCashier);
  assert.equal(restorePosCashierSession(cashier, []), null);
  assert.equal(restorePosCashierSession(null, [refreshedCashier]), null);
});

test("24 hours triggers a warning and leaves the shift available until closed", () => {
  const shift = { openedAt: "2026-11-27T10:00:00Z" };
  const threshold = Date.parse("2026-11-28T10:00:00Z");
  assert.equal(isPosShiftOvertime(shift, threshold - 1), false);
  assert.equal(isPosShiftOvertime(shift, threshold), true);
  assert.equal(findOpenStoreShift([shift]), shift);
  const closed = { ...shift, closedAt: "2026-11-28T11:00:00Z" };
  assert.equal(isPosShiftOvertime(closed, threshold + 3600000), false);
  assert.equal(findOpenStoreShift([closed]), null);
});
