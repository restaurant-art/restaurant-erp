import { salesBillLines } from "./sales-by-category.js";

const cents = (value) => Math.max(0, Math.round((Number(value) || 0) * 100));
const restaurantTypes = new Set(["dine-in", "takeaway", "delivery", "online"]);

export function refundBillsForPos(bills = [], mode = "restaurant") {
  return bills.filter((bill) => {
    const channel = String(bill.salesChannel || "").trim().toLowerCase();
    const restaurant = channel ? channel === "restaurant pos"
      : restaurantTypes.has(String(bill.orderType || "").trim().toLowerCase());
    return mode === "supermarket" ? !restaurant : restaurant;
  });
}

export function refundableBillItems(bill, refunds = []) {
  if (!bill) return [];
  const items = (Array.isArray(bill.items) ? bill.items : []).map((item, lineIndex) => ({
    item, lineIndex, quantity: Number(item.qty ?? item.quantity ?? 0),
  })).filter((line) => Number.isInteger(line.quantity) && line.quantity > 0);
  const billLines = salesBillLines(bill).filter((line) => line.itemLine);
  const lineWeights = billLines.map((line) => line.sales + line.tax);
  const weightTotal = lineWeights.reduce((sum, weight) => sum + weight, 0);
  const billCents = cents(bill.total);
  let allocated = 0;
  return items.map(({ item, lineIndex, quantity }, index) => {
    const lineCents = index === items.length - 1 ? billCents - allocated
      : Math.round(billCents * (lineWeights[index] || 0) / (weightTotal || 1));
    allocated += lineCents;
    const refunded = refunds
      .filter((refund) => refund.billId === bill.id || refund.billId === bill.orderNumber)
      .flatMap((refund) => refund.items || [])
      .filter((line) => Number(line.lineIndex) === lineIndex)
      .reduce((sum, line) => sum + Number(line.qty || 0), 0);
    return {
      lineIndex, id: item.id, name: item.name, quantity,
      refunded: Math.min(quantity, refunded), available: Math.max(0, quantity - refunded),
      lineCents: Math.max(0, lineCents),
      taxCents: billLines[index]?.tax || 0,
    };
  });
}

export function selectedBillRefund(items, quantities) {
  const selected = items.flatMap((line) => {
    const qty = Number(quantities?.[line.lineIndex] || 0);
    if (!Number.isInteger(qty) || qty <= 0 || qty > line.available) return [];
    const previousCents = Math.round(line.lineCents * line.refunded / line.quantity);
    const nextCents = Math.round(line.lineCents * (line.refunded + qty) / line.quantity);
    const previousTax = Math.round(line.taxCents * line.refunded / line.quantity);
    const nextTax = Math.round(line.taxCents * (line.refunded + qty) / line.quantity);
    return [{ lineIndex: line.lineIndex, productId: line.id, name: line.name, qty,
      amount: (nextCents - previousCents) / 100, taxAmount: (nextTax - previousTax) / 100 }];
  });
  return { items: selected, amount: selected.reduce((sum, item) => sum + item.amount, 0) };
}

export function refundItemsWithReasons(items, reasons = {}) {
  return items.map((item) => ({ ...item, reason: String(reasons[item.lineIndex] || "").trim() }));
}

export function refundReasonSummary(items, note = "") {
  return [items.map((item) => `${item.qty} × ${item.name}: ${item.reason}`).join("; "), String(note || "").trim()]
    .filter(Boolean).join(" | ");
}
