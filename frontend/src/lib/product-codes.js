export const isFiveDigitProductCode = (value) => /^[1-9][0-9]{3,63}$/.test(String(value ?? "").trim());

function identifiers(product) {
  return [product.sku, product.internalBarcode, product.barcode, product.batchBarcode, product.plu, product.pluNumber,
    ...(Array.isArray(product.eanMrpOptions) ? product.eanMrpOptions.map((entry) => entry?.barcode) : []),
    ...(Array.isArray(product.legacySkuBarcodes) ? product.legacySkuBarcodes : []),
    ...(Array.isArray(product.retiredSkuBarcodes) ? product.retiredSkuBarcodes : []),
    ...(Array.isArray(product.additionalBarcodes) ? product.additionalBarcodes : [])];
}

export function productCodeInUse(products = [], code, excludedId = "") {
  const candidate = String(code ?? "").trim();
  if (!candidate) return false;
  return products.some((product) => product && String(product.id) !== String(excludedId) && identifiers(product).some((value) => {
    const existing = String(value ?? "").trim();
    return existing === candidate || (/^[0-9]+$/.test(existing) && /^[0-9]+$/.test(candidate) && Number(existing) === Number(candidate));
  }));
}

export function nextProductCode(products = [], excludedId = "", reserved = []) {
  const used = new Set(reserved.map(Number));
  for (const product of products) {
    if (!product || String(product.id) === String(excludedId)) continue;
    for (const value of identifiers(product)) {
      const code = String(value ?? "").trim();
      if (/^[0-9]+$/.test(code)) used.add(Number(code));
    }
  }
  for (let number = 10000; number <= 99999; number += 1) {
    const code = String(number);
    if (!used.has(number)) return code;
  }
  throw new Error("All five-digit product barcodes for this store are in use.");
}
