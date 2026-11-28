import test from "node:test";
import assert from "node:assert/strict";
import { MAX_PRODUCT_IMPORT_ROWS, PRODUCT_COLUMNS, PRODUCT_TEMPLATE_COLUMNS, productWorkbook, productImportTemplateWorkbook, reviewProductRows } from "./product-master-excel.js";

const sheetRows = (records) => [
  { number: 1, cells: PRODUCT_COLUMNS },
  ...records.map((cells, index) => ({ number: index + 2, cells })),
];
const row = (overrides = {}) => PRODUCT_COLUMNS.map((column) => ({
  Name: "Milk", "Stock unit": "piece", Department: "Food & Beverage", Category: "Dairy",
  "GST rate": "5", "Purchase price": "50", MRP: "60", "Selling price": "55",
  ...overrides,
})[column] ?? "");

test("review accepts a new product and leaves SKU for global allocation", () => {
  const [result] = reviewProductRows(sheetRows([row()]), []);
  assert.deepEqual(result.errors, []);
  assert.equal(result.product.sku, "");
  assert.equal(result.product.price, 50);
  assert.equal(result.product.sellable, true);
});

test("template labels optional fields and blank values receive safe defaults", async () => {
  for (const field of ["SKU", "Wholesale price", "E-commerce price", "Card price", "Reorder level", "Brand", "Manufacturer", "Purchasable", "Sellable", "Status"]) {
    assert.ok(PRODUCT_TEMPLATE_COLUMNS.includes(`${field} (optional)`));
  }
  const [result] = reviewProductRows([
    { number: 1, cells: PRODUCT_TEMPLATE_COLUMNS },
    { number: 2, cells: row({ Name: "New milk" }) },
  ]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.product.sku, "");
  assert.equal(result.product.purchasable, true);
  assert.equal(result.product.sellable, true);
  assert.equal(result.product.status, "Active");
  assert.equal(result.product.wholesalePrice, "");
  const bytes = new TextDecoder().decode(await productImportTemplateWorkbook().arrayBuffer());
  assert.match(bytes, /SKU \(optional\)/);
});

test("import accepts required columns alone", () => {
  const required = ["Name", "Stock unit", "Department", "Category", "GST rate", "Purchase price", "MRP", "Selling price"];
  const [result] = reviewProductRows([
    { number: 1, cells: required },
    { number: 2, cells: ["Curd", "piece", "Food & Beverage", "Dairy", "5", "40", "50", "45"] },
  ]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.product.name, "Curd");
  assert.equal(result.product.sku, "");
});

test("review catches repeated products, used SKUs, invalid prices and HSN", () => {
  const records = sheetRows([
    row({ SKU: "12345", "HSN code": "123", "Selling price": "70" }),
    row({ SKU: "12345" }),
  ]);
  const results = reviewProductRows(records, [{ id: "old", name: "Milk", sku: "12345" }]);
  assert.match(results[0].errors.join(" "), /already exists/);
  assert.match(results[0].errors.join(" "), /HSN/);
  assert.match(results[0].errors.join(" "), /cannot exceed MRP/);
  assert.match(results[1].errors.join(" "), /SKU is already used/);
});

test("review handles blank spreadsheet columns without losing named fields", () => {
  const headers = [...PRODUCT_COLUMNS];
  headers[3] = "";
  const [result] = reviewProductRows([{ number: 1, cells: headers }, { number: 2, cells: row() }]);
  assert.match(result.errors.join(" "), /Department is required/);
});

test("export creates an XLSX ZIP workbook containing Product Master headings", async () => {
  const bytes = new Uint8Array(await productWorkbook([{ name: "Milk", sku: "12345", unit: "piece" }]).arrayBuffer());
  assert.equal(new DataView(bytes.buffer).getUint32(0, true), 0x04034b50);
  assert.match(new TextDecoder().decode(bytes), /xl\/worksheets\/sheet1.xml/);
  assert.match(new TextDecoder().decode(bytes), /Milk/);
});

test("reviews a full 50,000-product import without dropping rows", () => {
  const rows = [{ number: 1, cells: PRODUCT_COLUMNS }];
  for (let index = 0; index < MAX_PRODUCT_IMPORT_ROWS; index++) {
    rows.push({ number: index + 2, cells: row({ Name: `Product ${index + 1}` }) });
  }
  const results = reviewProductRows(rows);
  assert.equal(results.length, 50_000);
  assert.equal(results[0].product.name, "Product 1");
  assert.equal(results.at(-1).product.name, "Product 50000");
  assert.equal(results.filter((result) => result.errors.length).length, 0);
});
