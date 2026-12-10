import { unitLabel } from "./unit-display.js";
// Product Master spreadsheets use the ordinary XLSX ZIP/XML format. No external
// spreadsheet service or formula evaluation is involved.
import { tableWorkbook } from "./xlsx-workbook.js";
export const PRODUCT_COLUMNS = [
  "Name", "SKU", "Stock unit", "Department", "Category", "Subcategory", "HSN code",
  "GST rate", "Purchase price", "MRP", "Selling price", "Wholesale price",
  "E-commerce price", "Card price", "Reorder level", "Brand", "Manufacturer",
  "Purchasable", "Sellable", "Status",
];
const OPTIONAL_PRODUCT_COLUMNS = new Set([
  "SKU", "Subcategory", "HSN code", "Wholesale price", "E-commerce price", "Card price",
  "Reorder level", "Brand", "Manufacturer", "Purchasable", "Sellable", "Status",
]);
export const PRODUCT_TEMPLATE_COLUMNS = PRODUCT_COLUMNS.map((column) => OPTIONAL_PRODUCT_COLUMNS.has(column) ? `${column} (optional)` : column);

const decoder = new TextDecoder();
export const MAX_PRODUCT_IMPORT_ROWS = 50_000;
const cellIndex = (reference) => [...String(reference).matchAll(/[A-Z]/g)].reduce((n, match) => n * 26 + match[0].charCodeAt(0) - 64, 0) - 1;

export function productWorkbook(products = []) {
  const rows = products.map((product) => [
    product.name, product.sku, unitLabel(product.unit), product.department, product.category, product.subcategory,
    product.hsnCode, product.gstRate, product.price, product.mrp, product.sellingPrice,
    product.wholesalePrice, product.ecommercePrice, product.cardPrice, product.reorder,
    product.brand, product.manufacturer, product.purchasable === false ? "No" : "Yes",
    product.sellable === false ? "No" : "Yes", product.status || "Active",
  ]);
  return tableWorkbook(PRODUCT_COLUMNS, rows, "Products");
}

export function productImportTemplateWorkbook() {
  return tableWorkbook(PRODUCT_TEMPLATE_COLUMNS, [], "Products");
}

function parseXml(source) {
  const document = new DOMParser().parseFromString(source, "application/xml");
  if (document.querySelector("parsererror")) throw new Error("The Excel workbook contains invalid XML.");
  return document;
}
const tags = (element, name) => [...element.getElementsByTagNameNS("*", name)];
const first = (element, name) => tags(element, name)[0];

async function unzipWorkbook(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("This is not a valid .xlsx workbook.");
  const count = view.getUint16(end + 10, true), entries = new Map();
  let position = view.getUint32(end + 16, true);
  if (count > 1000) throw new Error("The workbook has too many files.");
  for (let i = 0; i < count; i++) {
    if (view.getUint32(position, true) !== 0x02014b50) throw new Error("The workbook ZIP directory is damaged.");
    const method = view.getUint16(position + 10, true), size = view.getUint32(position + 20, true);
    if (view.getUint32(position + 24, true) > 150_000_000) throw new Error("A workbook sheet is too large to import.");
    const nameLength = view.getUint16(position + 28, true), extra = view.getUint16(position + 30, true), comment = view.getUint16(position + 32, true);
    const offset = view.getUint32(position + 42, true);
    const name = decoder.decode(bytes.slice(position + 46, position + 46 + nameLength));
    entries.set(name, { method, size, offset }); position += 46 + nameLength + extra + comment;
  }
  async function read(name) {
    const entry = entries.get(name);
    if (!entry) throw new Error(`Missing Excel file: ${name}`);
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    const compressed = bytes.slice(start, start + entry.size);
    if (entry.method === 0) return decoder.decode(compressed);
    if (entry.method !== 8 || typeof DecompressionStream === "undefined") throw new Error("This Excel compression format is unsupported in this browser.");
    return decoder.decode(await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
  }
  return read;
}

export async function readProductWorkbook(file) {
  if (!/\.xlsx$/i.test(file.name || "")) throw new Error("Choose an Excel .xlsx file.");
  if (file.size > 50_000_000) throw new Error("Choose a workbook smaller than 50 MB.");
  const read = await unzipWorkbook(await file.arrayBuffer());
  const workbook = parseXml(await read("xl/workbook.xml"));
  const sheet = first(workbook, "sheet");
  if (!sheet) throw new Error("The workbook has no worksheet.");
  const relationId = sheet.getAttribute("r:id") || sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
  const relations = parseXml(await read("xl/_rels/workbook.xml.rels"));
  const relation = tags(relations, "Relationship").find((entry) => entry.getAttribute("Id") === relationId);
  if (!relation) throw new Error("The first worksheet is missing.");
  const target = relation.getAttribute("Target").replace(/^\//, "");
  const sheetPath = target.startsWith("xl/") ? target : `xl/${target}`;
  const shared = await read("xl/sharedStrings.xml").then((source) => tags(parseXml(source), "si").map((entry) => tags(entry, "t").map((part) => part.textContent).join(""))).catch((error) => {
    if (String(error.message).startsWith("Missing Excel file")) return [];
    throw error;
  });
  const worksheet = parseXml(await read(sheetPath));
  const rows = tags(first(worksheet, "sheetData") || worksheet, "row");
  if (rows.length > MAX_PRODUCT_IMPORT_ROWS + 1) throw new Error("Import up to 50,000 products at a time.");
  return rows.map((row) => {
    const cells = [];
    for (const cell of tags(row, "c")) {
      if (first(cell, "f")) throw new Error(`Formula in row ${row.getAttribute("r")}. Paste values before importing.`);
      const column = cellIndex(cell.getAttribute("r"));
      if (column < 0 || column > 100) continue;
      const type = cell.getAttribute("t"), value = type === "inlineStr" ? tags(first(cell, "is") || cell, "t").map((part) => part.textContent).join("") : first(cell, "v")?.textContent || "";
      cells[column] = type === "s" ? shared[Number(value)] ?? "" : value;
    }
    return { number: Number(row.getAttribute("r")) || 0, cells };
  });
}

const normalize = (value) => String(value ?? "").trim();
const normalizeHeading = (value) => normalize(value).replace(/\s*\(optional\)$/i, "");
const flag = (value, fallback, label, errors) => {
  if (!normalize(value)) return fallback;
  if (/^(yes|true|1)$/i.test(normalize(value))) return true;
  if (/^(no|false|0)$/i.test(normalize(value))) return false;
  errors.push(`${label} must be Yes or No`); return fallback;
};
const amount = (value, label, errors, required = false) => {
  const text = normalize(value);
  if (!text && !required) return "";
  if (!text || !/^\d+(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text))) {
    errors.push(`${label} must be a number of zero or more`); return 0;
  }
  if ((text.split(".")[1] || "").length > 8 || Number(text) >= 1e14) errors.push(`${label} supports up to eight decimal places and must be below 10¹⁴`);
  return Number(text);
};

export function reviewProductRows(rows, existing = []) {
  const header = rows[0] ? Array.from(rows[0].cells, normalizeHeading) : null;
  if (!header || !header.includes("Name") || !header.includes("Stock unit") || !header.includes("Category")) {
    throw new Error("The first row needs Name, Stock unit, and Category columns. Download the Product Master template.");
  }
  if (new Set(header.filter(Boolean)).size !== header.filter(Boolean).length) throw new Error("The spreadsheet has duplicate column headings.");
  const values = rows.slice(1).filter((row) => row.cells.some((cell) => normalize(cell)));
  if (!values.length) throw new Error("The spreadsheet contains no products.");
  const seenNames = new Set(existing.filter((item) => !item.parentProductId).map((item) => normalize(item.name).toLowerCase()));
  const seenCodes = new Set(existing.map((item) => normalize(item.sku)));
  return values.map((row) => {
    const source = Object.fromEntries(header.map((name, index) => [name, row.cells[index]]).filter(([name]) => name));
    const errors = [], name = normalize(source.Name), sku = normalize(source.SKU);
    if (!name) errors.push("Name is required");
    if (name && seenNames.has(name.toLowerCase())) errors.push("Product name already exists in this store or file");
    if (sku && !/^[1-9]\d{3,63}$/.test(sku)) errors.push("SKU must contain 4 to 64 digits starting with a non-zero digit");
    if (sku && seenCodes.has(sku)) errors.push("SKU is already used in this store or file");
    const unit = normalize(source["Stock unit"]), department = normalize(source.Department), category = normalize(source.Category);
    if (!unit) errors.push("Stock unit is required");
    if (!department) errors.push("Department is required");
    if (!category) errors.push("Category is required");
    const hsn = normalize(source["HSN code"]);
    if (hsn && !/^(?:\d{4}|\d{6}|\d{8})$/.test(hsn)) errors.push("HSN code must have 4, 6, or 8 digits");
    const gst = amount(source["GST rate"], "GST rate", errors, true);
    if (gst !== "" && ![0, 3, 5, 12, 18, 28, 40].includes(gst)) errors.push("GST rate is not supported");
    const purchasable = flag(source.Purchasable, true, "Purchasable", errors), sellable = flag(source.Sellable, true, "Sellable", errors);
    if (!purchasable && !sellable) errors.push("Enable purchasing or selling");
    const price = amount(source["Purchase price"], "Purchase price", errors, true);
    const mrp = amount(source.MRP, "MRP", errors, sellable);
    const sellingPrice = amount(source["Selling price"], "Selling price", errors, sellable);
    const wholesalePrice = amount(source["Wholesale price"], "Wholesale price", errors);
    const ecommercePrice = amount(source["E-commerce price"], "E-commerce price", errors);
    const cardPrice = amount(source["Card price"], "Card price", errors);
    const reorder = amount(source["Reorder level"], "Reorder level", errors);
    for (const [label, value] of [["Selling price", sellingPrice], ["Wholesale price", wholesalePrice], ["E-commerce price", ecommercePrice], ["Card price", cardPrice]]) {
      if (sellable && value !== "" && value > mrp) errors.push(`${label} cannot exceed MRP`);
    }
    const status = normalize(source.Status) || "Active";
    if (!["Active", "Inactive"].includes(status)) errors.push("Status must be Active or Inactive");
    if (name) seenNames.add(name.toLowerCase()); if (sku) seenCodes.add(sku);
    return { row: row.number, errors, product: {
      name, sku, unit, department, category, subcategory: normalize(source.Subcategory), hsnCode: hsn,
      gstRate: gst, price, mrp: mrp === "" ? 0 : mrp, sellingPrice: sellingPrice === "" ? 0 : sellingPrice,
      wholesalePrice, ecommercePrice, cardPrice, reorder: reorder === "" ? 0 : reorder,
      brand: normalize(source.Brand), manufacturer: normalize(source.Manufacturer), purchasable, sellable,
      status, productType: !sellable ? "Asset" : !purchasable ? "Sell only" : "Product",
    } };
  });
}
