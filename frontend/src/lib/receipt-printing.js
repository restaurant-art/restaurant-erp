export function receiptFontSize(value) {
  const preset = { Small: 12, Normal: 13, Large: 15 }[value];
  const size = Number.parseFloat(preset ?? value);
  return Number.isFinite(size) ? Math.min(22, Math.max(10, Math.round(size))) : 13;
}

export function receiptPaperWidth(paper) {
  return paper === "58mm" ? 54 : 72;
}

export function receiptDetailRows(bill, template, formatDateTime) {
  const rows = [];
  if (template.showOrderInfo !== false) {
    rows.push(["Order number", bill.orderNumber || bill.id || "—"]);
    rows.push(["Date & time", formatDateTime(bill.createdAt || bill.completedAt)]);
    if (bill.waiter || bill.waiterName) rows.push(["Waiter", bill.waiter || bill.waiterName]);
    if (Number(bill.guestCount) > 0) rows.push(["Guests", bill.guestCount]);
  }
  if (template.showPayment !== false && bill.payment) rows.push(["Payment", bill.payment]);
  if (template.showCustomer !== false) {
    if (bill.customerName) rows.push(["Customer name", bill.customerName]);
    if (bill.customerMobile) rows.push(["Customer mobile", bill.customerMobile]);
    if (bill.customerLocation) rows.push(["Location", bill.customerLocation]);
  }
  return rows;
}

export function receiptTaxBreakup(bill) {
  const tax = Number(bill.tax || 0);
  const cgst = Number(bill.cgst ?? Math.round(tax * 50) / 100);
  return { cgst, sgst: Number(bill.sgst ?? Math.round((tax - cgst) * 100) / 100) };
}

const escapeAttribute = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));

// The receipt has its own stylesheet: QZ must not inherit screen zoom, theme,
// checkout-panel sizing, or the app's browser-print visibility rules.
export function buildQzReceiptHtml({ markup, css, paper, fontSize, baseUrl }) {
  const width = receiptPaperWidth(paper);
  const size = receiptFontSize(fontSize);
  const base = new URL(baseUrl);
  if (!["https:", "http:"].includes(base.protocol)) throw new Error("Invalid receipt base URL");
  return `<!doctype html><html><head><meta charset="utf-8"><base href="${escapeAttribute(base.href)}"><style>${css}\n@page{margin:0}html,body{margin:0;padding:0;width:${width}mm;background:#fff;color:#000}.receipt-document.print-bill,.receipt-document.billing-test-receipt{display:block!important;position:static!important;left:auto!important;top:auto!important;transform:none!important;visibility:visible!important;width:${width}mm!important;max-width:none!important;font-size:${size}px!important;margin:0!important}</style></head><body>${markup}</body></html>`;
}
