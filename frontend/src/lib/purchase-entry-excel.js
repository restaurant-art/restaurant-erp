import { purchaseUnitOptions, resolvePurchaseQuantity } from "./purchase-units.js";

export const PURCHASE_ENTRY_COLUMNS = [
  "SKU", "Quantity", "Purchase unit (optional)", "Cost / unit", "Discount % (optional)",
  "Selling / unit (optional)", "GST % (optional)", "Net contents (optional)", "Net unit (optional)",
];

const clean = (value) => String(value ?? "").trim();
const heading = (value) => clean(value).toLowerCase().replace(/\s*\(optional\)$/, "");
const number = (value, label, errors, { required = false, positive = false, max = Infinity } = {}) => {
  const raw = clean(value).replace(/%$/, "").trim();
  if (!raw && !required) return "";
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed) || parsed < (positive ? Number.EPSILON : 0) || parsed > max) {
    errors.push(`${label} must be ${positive ? "greater than zero" : `between 0 and ${max === Infinity ? "a valid amount" : max}`}`);
    return "";
  }
  return raw;
};

export function reviewPurchaseEntryRows(rows, products) {
  const headers = (rows[0]?.cells || []).map(heading);
  for (const required of ["sku", "quantity", "cost / unit"]) {
    if (!headers.includes(required)) throw new Error("The Excel file needs SKU, Quantity, and Cost / unit columns. Download the purchase entry template.");
  }
  if (new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length) throw new Error("The Excel file has duplicate columns.");
  const data = rows.slice(1).filter((row) => row.cells.some((cell) => clean(cell)));
  if (!data.length) throw new Error("The Excel file has no purchase items.");
  if (data.length > 500) throw new Error("Import up to 500 purchase lines at a time.");
  const bySku = new Map();
  for (const product of products) {
    const sku = clean(product.sku).toLowerCase();
    if (!sku) continue;
    bySku.set(sku, [...(bySku.get(sku) || []), product]);
  }
  return data.map((row) => {
    const source = Object.fromEntries(headers.map((key, index) => [key, clean(row.cells[index])]).filter(([key]) => key));
    const errors = [];
    const sku = source.sku || "";
    const matches = bySku.get(sku.toLowerCase()) || [];
    if (!sku) errors.push("SKU is required");
    else if (!matches.length) errors.push(`SKU ${sku} is not in Product Master`);
    else if (matches.length > 1) errors.push(`SKU ${sku} matches more than one product`);
    const product = matches.length === 1 ? matches[0] : null;
    const quantity = number(source.quantity, "Quantity", errors, { required: true, positive: true });
    const unitCost = number(source["cost / unit"], "Cost / unit", errors, { required: true });
    const discountPercent = number(source["discount %"], "Discount %", errors, { max: 100 });
    const sellingPrice = number(source["selling / unit"], "Selling / unit", errors);
    const taxRate = number(source["gst %"], "GST %", errors, { max: 100 });
    const netContents = number(source["net contents"], "Net contents", errors, { positive: true });
    const netUnit = source["net unit"] || "";
    const requestedUnit = source["purchase unit"] || "";
    let option = null;
    if (product) {
      const options = purchaseUnitOptions(product);
      option = requestedUnit
        ? options.find((entry) => [entry.key, entry.name, entry.purchaseUnit?.name].some((value) => clean(value).toLowerCase() === requestedUnit.toLowerCase()))
        : options[0];
      if (!option) errors.push(`Purchase unit ${requestedUnit || "for this product"} is unavailable`);
      if (option?.purchaseUnit?.mode === "delivery" && !netContents && !option.purchaseUnit.quantity) errors.push("Net contents is required for this purchase unit");
      if (netContents && option?.purchaseUnit?.mode !== "delivery") errors.push("Net contents applies only to a delivery purchase unit");
      if (option && quantity && !errors.length) {
        try {
          const purchaseUnit = option.purchaseUnit
            ? { ...option.purchaseUnit, ...(netContents ? { quantity: netContents } : {}), ...(netUnit ? { unit: netUnit } : {}) }
            : null;
          resolvePurchaseQuantity(product, { quantity, unit: purchaseUnit?.name || option.name, purchaseUnit });
        } catch (error) { errors.push(error.message); }
      }
    }
    if (netContents && !netUnit && !option?.purchaseUnit?.unit) errors.push("Net unit is required when net contents is entered");
    return { row: row.number, sku, product, option, quantity, unitCost, discountPercent, sellingPrice, taxRate, netContents, netUnit, errors };
  });
}
