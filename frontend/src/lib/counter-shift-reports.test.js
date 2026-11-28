import test from "node:test";
import assert from "node:assert/strict";
import { openCounterShifts } from "./counter-shift-reports.js";
import { buildDashboardOperationalReports } from "./dashboard-operational-reports.js";

test("open counter drill-down includes earlier unclosed shifts, not closing records or other stores", () => {
  const shifts = [
    { id: "overnight", storeId: "testt", cashierName: "Cashier 1", openedAt: "2026-11-24T19:00:00+05:30", openingBalance: 500 },
    { id: "closed", storeId: "testt", openedAt: "2026-11-26T09:00:00+05:30", closedAt: "2026-11-26T19:00:00+05:30" },
    { id: "another-store", storeId: "test2", openedAt: "2026-11-27T09:00:00+05:30" },
  ];
  const active = openCounterShifts(shifts, "testt");
  assert.deepEqual(active.map((shift) => shift.id), ["overnight"]);
  assert.equal(active[0].openingBalance, 500);
  const card = buildDashboardOperationalReports({ shifts, storeId: "testt", now: new Date("2026-11-27T10:00:00+05:30") })
    .find((report) => report.id === "open-counters");
  assert.equal(card.count, active.length);
  assert.equal(card.module, "reports");
  assert.equal(card.view, "Open counter shifts");
});

test("legacy branch-scoped shifts remain visible and disappear from the active report after closing", () => {
  const shifts = [
    { id: "legacy", cashierName: "Legacy cashier" },
    { id: "newer", openedAt: "2026-11-27T09:00:00+05:30", closedAt: "" },
  ];
  assert.deepEqual(openCounterShifts(shifts, "testt").map((shift) => shift.id), ["newer", "legacy"]);
  assert.equal(shifts[0].id, "legacy", "report sorting does not rewrite saved shift order");
  const closed = shifts.map((shift) => ({ ...shift, closedAt: "2026-11-27T17:00:00+05:30" }));
  assert.deepEqual(openCounterShifts(closed, "testt"), []);
  assert.deepEqual(openCounterShifts(null, "testt"), []);
});
