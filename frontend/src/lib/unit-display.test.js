import test from "node:test";
import assert from "node:assert/strict";
import { distinctUnitOptions, unitLabel } from "./unit-display.js";

test("piece spellings display as PCS while measured and pack units retain their labels", () => {
  for (const unit of ["piece", "pieces", "PC", "pcs", "PCS"]) assert.equal(unitLabel(unit), "PCS");
  for (const unit of ["kg", "g", "packet", "box", "cyl"]) assert.equal(unitLabel(unit), unit);
});

test("unit options show one PCS and retain the selected legacy value", () => {
  assert.deepEqual(distinctUnitOptions(["pcs", "piece", "PCS", "kg", "g"], "piece"), ["piece", "kg", "g"]);
  assert.deepEqual(distinctUnitOptions(["piece", "pcs", "box"], "pcs"), ["pcs", "box"]);
});
