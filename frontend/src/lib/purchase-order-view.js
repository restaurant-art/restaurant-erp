export const PURCHASE_ORDER_COLUMNS = [
  ["poNumber", "PO number"], ["orderDate", "Order date"], ["vendor", "Vendor"], ["itemCount", "Items"],
  ["expectedDate", "Expected delivery"], ["subtotal", "Subtotal"], ["discount", "Discount"], ["gst", "GST"],
  ["total", "Total"], ["status", "Status"], ["reference", "Supplier reference"], ["notes", "Notes"], ["actions", "Actions"],
];
export const PURCHASE_ORDER_DEFAULT_HIDDEN = ["subtotal", "discount", "gst", "reference", "notes"];
export const PURCHASE_ORDER_COLUMN_GROUPS = [
  ["Order details", ["poNumber", "orderDate", "vendor", "reference", "notes"]],
  ["Delivery & progress", ["itemCount", "expectedDate", "status"]],
  ["Order value", ["subtotal", "discount", "gst", "total"]], ["Actions", ["actions"]],
];
export const PURCHASE_ORDER_FILTER_FIELDS = [
  ["vendor", "Vendor"], ["status", "Status"], ["orderDate", "Order date"], ["expectedDate", "Expected delivery"],
  ["deliveryStatus", "Delivery status"], ["product", "Product"], ["sku", "SKU"], ["reference", "Supplier reference"],
];
export const PURCHASE_ORDER_SORT_GROUPS = [
  ["Order", [["orderDate:desc", "Order date (newest first)"], ["orderDate:asc", "Order date (oldest first)"],
    ["poNumber:asc", "PO number (low–high)"], ["poNumber:desc", "PO number (high–low)"],
    ["expectedDate:asc", "Delivery date (earliest first)"], ["expectedDate:desc", "Delivery date (latest first)"]]],
  ["Vendor", [["vendor:asc", "Vendor (A–Z)"], ["vendor:desc", "Vendor (Z–A)"]]],
  ["Value & items", [["total:asc", "Total (low–high)"], ["total:desc", "Total (high–low)"],
    ["itemCount:asc", "Items (low–high)"], ["itemCount:desc", "Items (high–low)"]]],
];
const text = (value) => String(value ?? "").trim();
export function purchaseOrderFilterValue(order, field, today = "") {
  if (field === "product" || field === "sku") return [...new Set((order.lines || [])
    .map((line) => text(field === "product" ? line.itemName || line.name : line.sku)).filter(Boolean))];
  if (field === "deliveryStatus") {
    if (["Closed", "Cancelled"].includes(order.status)) return order.status;
    const expected = text(order.expectedDate).slice(0, 10);
    if (!expected) return "Not scheduled";
    if (expected === today) return "Due today";
    return today && expected < today ? "Overdue" : "Upcoming";
  }
  if (field === "orderDate" || field === "expectedDate") return text(order[field]).slice(0, 10) || "Not set";
  return text(order[field]);
}
export function filterAndSortPurchaseOrders(orders, { query = "", filters = {}, sort = "default", today = "" } = {}) {
  const term = query.trim().toLowerCase();
  const activeFilters = Object.entries(filters).filter(([, value]) => value);
  const result = orders.filter((order) => {
    const haystack = [order.poNumber, order.vendor, order.reference, order.notes,
      ...purchaseOrderFilterValue(order, "product"), ...purchaseOrderFilterValue(order, "sku")].map(text).join(" ").toLowerCase();
    return (!term || haystack.includes(term)) && activeFilters.every(([field, selected]) => {
      const value = purchaseOrderFilterValue(order, field, today);
      return Array.isArray(value) ? value.includes(selected) : value === selected;
    });
  });
  if (!PURCHASE_ORDER_SORT_GROUPS.some(([, options]) => options.some(([key]) => key === sort))) return result;
  const [field, direction] = sort.split(":");
  const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  return result.sort((left, right) => {
    const first = field === "itemCount" ? left.itemCount ?? left.lines?.length : left[field];
    const second = field === "itemCount" ? right.itemCount ?? right.lines?.length : right[field];
    if (first === "" || first == null) return second === "" || second == null ? 0 : 1;
    if (second === "" || second == null) return -1;
    const comparison = ["total", "itemCount"].includes(field) ? Number(first) - Number(second) : collator.compare(text(first), text(second));
    return direction === "desc" ? -comparison : comparison;
  });
}
export function purchaseOrderHiddenColumns(saved) {
  if (!Array.isArray(saved)) return [...PURCHASE_ORDER_DEFAULT_HIDDEN];
  const known = new Set(PURCHASE_ORDER_COLUMNS.map(([key]) => key));
  const hidden = [...new Set(saved.filter((key) => known.has(key)))];
  return hidden.length < known.size ? hidden : [...PURCHASE_ORDER_DEFAULT_HIDDEN];
}
