import { calculateInclusiveBill } from "./pos-bill-totals.js";
import { normalizeTableOrder, tableLineBatchLabel } from "./table-order-lines.js";

export function openBillsForTable(orders, tableId, storeId) {
  return (orders || []).filter((order) => String(order.tableId) === String(tableId)
    && String(order.storeId) === String(storeId)
    && !["paid", "cancelled"].includes(String(order.status || "").trim().toLowerCase()));
}

// A table bill is a preview of saved, active items. Printing it never checks out
// the order or copies payment/discount fields from a previous sale.
export function buildTableBillPreview(order) {
  if (!order || ["paid", "cancelled"].includes(String(order.status || "").trim().toLowerCase())) return null;
  const normalized = normalizeTableOrder(order);
  const items = normalized.items.filter((item) => Number(item.qty) > 0).map((item) => ({
    ...item, qty: Number(item.qty), orderBatchLabel: tableLineBatchLabel(normalized, item),
  }));
  return {
    id: order.id, orderNumber: order.orderNumber || order.id,
    tableId: order.tableId, tableName: order.tableName, storeId: order.storeId,
    createdAt: order.createdAt, waiterName: order.waiterName, guestCount: order.guestCount,
    customerName: order.customerName, customerMobile: order.customerMobile,
    orderType: "Dine-in", pricingMode: "Retail", payment: "Pending",
    items, itemCount: items.reduce((count, item) => count + item.qty, 0),
    ...calculateInclusiveBill(items), discount: 0, roundOff: 0,
  };
}
