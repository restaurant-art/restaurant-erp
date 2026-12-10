export function listPluProducts(items = [], query = "") {
  const normalizedQuery = String(query || "").trim().toLowerCase();

  return items
    .filter((item) => !item?.parentProductId)
    .filter((item) => Boolean(item?.pluEnabled ?? item?.plu) && String(item?.plu || "").trim())
    .filter((item) => !normalizedQuery || [
      item.name,
      item.sku,
      item.plu,
      item.barcode,
      item.hsnCode,
      item.department,
      item.category,
      item.subcategory,
      item.brand,
      item.manufacturer,
    ].some((value) => String(value ?? "").toLowerCase().includes(normalizedQuery)))
    .sort((left, right) => String(left.plu || "").localeCompare(String(right.plu || ""), undefined, { numeric: true }));
}

function numericCodeKey(value) {
  const code = String(value ?? "").trim();
  return /^\d+$/.test(code) ? code.replace(/^0+(?=\d)/, "") : "";
}

export function productPluError(items, productId, value) {
  const code = String(value ?? "").trim();
  if (!/^\d+$/.test(code)) return "Enter a PLU number using digits only.";
  const key = numericCodeKey(code);
  const product = items.find((item) => String(item.id) === String(productId));
  if (product?.pluEnabled && key === numericCodeKey(product.plu)) return "";
  const duplicate = items.find((item) => String(item.id) !== String(productId) &&
    String(item.parentProductId || "") !== String(productId) &&
    [item.pluEnabled ?? Boolean(item.plu) ? item.plu : "", item.internalBarcode, item.sku, item.barcode]
      .some((other) => numericCodeKey(other) === key));
  return duplicate ? "This number is already used by " + duplicate.name + ". Enter another PLU number." : "";
}

export function updateProductPlu(items, productId, value, updatedAt = new Date().toISOString()) {
  if (productPluError(items, productId, value)) return items;
  return items.map((item) => String(item.id) === String(productId) || String(item.parentProductId || "") === String(productId)
    ? { ...item, pluEnabled: true, plu: String(value).trim(), updatedAt } : item);
}

export function nextAvailableProductPlu(items = [], excludedProductId = "") {
  const used = new Set();
  for (const item of items) {
    if (item?.parentProductId || String(item?.id || "") === String(excludedProductId || "")) continue;
    if (item?.pluEnabled ?? Boolean(item?.plu)) {
      const plu = numericCodeKey(item?.plu);
      if (plu) used.add(plu);
    }
    const internalBarcode = numericCodeKey(item?.internalBarcode);
    if (internalBarcode) used.add(internalBarcode);
  }
  let number = 1;
  while (used.has(String(number))) number += 1;
  return String(number);
}

export function nextProductPlu(items = [], productId = "") {
  const product = items.find((item) => String(item?.id || "") === String(productId || "") && !item?.parentProductId);
  return product ? nextAvailableProductPlu(items, productId) : "";
}

export function addProductToPlu(items = [], productId = "", updatedAt = new Date().toISOString()) {
  const plu = nextProductPlu(items, productId);
  if (!plu) return items;
  return items.map((item) => (String(item?.id || "") === String(productId || "") || String(item?.parentProductId || "") === String(productId || ""))
    ? { ...item, pluEnabled: true, plu, updatedAt }
    : item);
}
