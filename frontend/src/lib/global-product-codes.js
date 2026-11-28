import { isFiveDigitProductCode } from "./product-codes.js";

export async function reserveGlobalProductCode(storeId, product, request, preferred = "") {
  const result = await request(`/api/barcodes/${encodeURIComponent(storeId)}/allocate-sku/`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ product_id: String(product.id), preferred }),
  });
  if (result?.global !== true || result.product_id !== String(product.id) || !isFiveDigitProductCode(result.sku)) {
    throw new Error("The server did not confirm a unique SKU. Retry saving this product.");
  }
  const next = { ...product, sku: result.sku, internalBarcode: result.sku, globalSku: true };
  for (const field of ["plu", "pluNumber"]) {
    if (product[field] && String(product[field]) === String(product.sku)) next[field] = result.sku;
  }
  return next;
}
