import { normalizeTableOrder } from "./table-order-lines.js";

export async function refreshRejectedQrMirrors(orders, savedOrders, readPublicOrder) {
  const previous = new Map(savedOrders.map(order => [JSON.stringify([order.storeId, order.id]), order]));
  const result = [];
  for (const order of orders) {
    const saved = previous.get(JSON.stringify([order.storeId, order.id]));
    if (order.source !== "QR" || (saved?.source === "QR" && saved.status === order.status &&
        JSON.stringify(saved.items) === JSON.stringify(order.items))) {
      result.push(order);
      continue;
    }
    let row;
    try {
      row = await readPublicOrder(order.id);
    } catch (error) {
      if (error.status !== 404) throw error;
      // An orphaned browser mirror cannot establish a new QR sale.
      if (saved) result.push(saved);
      continue;
    }
    if (String(row.store_id) !== String(order.storeId) || String(row.id) !== String(order.id) || !Array.isArray(row.items)) {
      throw new Error("QR order details do not match the selected store.");
    }
    result.push(normalizeTableOrder({ ...order, items: row.items, itemCount: row.item_count,
      subtotal: Number(row.subtotal), publicUpdatedAt: row.updated_at,
      status: row.status === "New" ? "QR order received" : row.status }));
  }
  return result;
}
