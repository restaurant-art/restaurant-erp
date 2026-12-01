import test from "node:test";
import assert from "node:assert/strict";
import { STOCK_COUNT_COLUMNS, reviewStockCountWorkbook, stockCountWorkbook } from "./stock-count-excel.js";

const stockRows = [
  { sku: "10001", name: "Rice", balance: "new:1", quantity: "0", count_factor: "1", count_unit: "piece" },
  { sku: "10002", name: "Coffee", balance: "balance:2", quantity: "5", count_factor: "1", count_unit: "piece" },
];
const sheet = (entries) => [{ number: 1, cells: STOCK_COUNT_COLUMNS }, ...entries.map((cells, index) => ({ number: index + 2, cells }))];

test("stock Excel fills only entered quantities, including zero", () => {
  const result = reviewStockCountWorkbook(sheet([
    ["10001", "Rice", "new:1", "0", "piece", "12"],
    ["10002", "Coffee", "balance:2", "5", "piece", "0"],
  ]), stockRows);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.quantities, { "new:1": "12", "balance:2": "0" });
});

test("stock Excel refuses unknown, duplicate and ambiguous stock rows", () => {
  const rows = [...stockRows, { ...stockRows[1], balance: "balance:3" }];
  const result = reviewStockCountWorkbook(sheet([
    ["99999", "Unknown", "", "", "piece", "2"],
    ["10002", "Coffee", "", "", "piece", "4"],
    ["10001", "Rice", "new:1", "0", "piece", "3"],
    ["10001", "Rice", "new:1", "0", "piece", "4"],
  ]), rows);
  assert.equal(result.errors.length, 3);
  assert.deepEqual(result.quantities, { "new:1": "3" });
});

test("stock Excel requires whole unopened packs and leaves blank rows unchanged", () => {
  const rows = [{ ...stockRows[0], count_basis: "sealed" }];
  assert.match(reviewStockCountWorkbook(sheet([["10001", "Rice", "new:1", "0", "piece", "1.5"]]), rows).errors[0], /whole pack/);
  assert.match(reviewStockCountWorkbook(sheet([["10001", "Rice", "new:1", "0", "piece", ""]]), rows).errors[0], /at least one/);
});

test("stock template includes SKU, stock row, and blank new quantity", async () => {
  const text = new TextDecoder().decode(await stockCountWorkbook(stockRows).arrayBuffer());
  assert.match(text, /New stock quantity/);
  assert.match(text, /new:1/);
  assert.match(text, /10001/);
});
