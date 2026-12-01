export function billOrigin(bill = {}) {
  const source = bill.orderSource || (bill.tableOrderId || bill.tableName
    ? (bill.source === "QR" || bill.waiter === "QR customer" ? "QR table order" : "Table order")
    : bill.salesChannel === "Supermarket POS" ? "ERP POS" : bill.salesChannel || "Not recorded");
  const cashier = bill.cashier || bill.cashierName || "Not recorded";
  const orderedBy = bill.orderedBy || bill.waiter || bill.waiterName
    || (!bill.tableOrderId && !bill.tableName ? cashier : "Not recorded");
  return { source, cashier, orderedBy };
}

export function billOriginDetails(bill = {}) {
  const origin = billOrigin(bill);
  return [
    ["Bill source", origin.source],
    ["Order taken by", origin.orderedBy],
    ["Billed by", origin.cashier],
    ["Cashier ID", bill.cashierId],
    ["Order staff ID", bill.orderedById || bill.waiterId],
    ["Table", bill.tableName],
  ].filter(([, value]) => value);
}
