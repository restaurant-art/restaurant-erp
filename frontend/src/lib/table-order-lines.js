const positive = (value) => Math.max(0, Number.isFinite(Number(value)) ? Number(value) : 0);
const noteText = (value) => String(value || "").trim().slice(0, 240);
const amount = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

export function getTableLineKey(item) {
  return String((item?.lineId || item?.id) ?? "");
}

export function tableOrderTotals(items = []) {
  return {
    itemCount: items.reduce((sum, item) => sum + positive(item.qty), 0),
    subtotal: amount(items.reduce((sum, item) => sum + positive(item.price) * positive(item.qty), 0)),
  };
}

export function normalizeTableOrder(order = {}) {
  order = order && typeof order === "object" && !Array.isArray(order) ? order : {};
  const seen = new Set();
  const items = (Array.isArray(order.items) ? order.items : []).map((item, index) => {
    const fallback = `line-${String(item.id ?? "item")}-${index}`;
    let lineId = String(item.lineId || fallback);
    if (seen.has(lineId)) lineId = fallback;
    while (seen.has(lineId)) lineId += "-duplicate";
    seen.add(lineId);
    return { ...item, lineId, notes: noteText(item.notes) };
  });
  const previous = new Map(Object.entries(order.kotQuantities && typeof order.kotQuantities === "object" ? order.kotQuantities : {}).map(([key, value]) => [key, positive(value)]));
  const credits = new Map(items.map((item) => [item.lineId, Math.min(positive(item.qty), previous.get(item.lineId) || 0)]));
  const products = new Map();
  items.forEach((item) => {
    const product = String(item.id ?? "");
    if (!products.has(product)) products.set(product, []);
    products.get(product).push(item);
  });
  products.forEach((lines, product) => {
    // When both formats exist, line credits are already part of the legacy
    // product total. Allocate only the remainder across this product's lines.
    let remaining = Math.max(0, (previous.get(product) || 0) - lines.reduce((sum, item) => sum + credits.get(item.lineId), 0));
    lines.forEach((item) => {
      const existing = credits.get(item.lineId);
      const assigned = Math.min(positive(item.qty) - existing, remaining);
      credits.set(item.lineId, existing + assigned);
      remaining -= assigned;
    });
  });
  return {
    ...order,
    items,
    kotQuantities: Object.fromEntries([...credits].filter(([, qty]) => qty > 0)),
  };
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalValue(value[key])]));
  }
  return value;
}

export function tableOrderFingerprint(order) {
  const normalized = normalizeTableOrder(order);
  return JSON.stringify(canonicalValue({
    status: normalized.status || "",
    items: normalized.items,
    kotQuantities: normalized.kotQuantities,
    kotBatches: normalized.kotBatches || [],
    cancellations: normalized.cancellations || [],
    guestCount: normalized.guestCount,
    customerNote: normalized.customerNote || "",
  }));
}

function requireUnpaid(order, allowBilling = true) {
  const status = String(order.status || "").trim().toLowerCase();
  if (["paid", "cancelled"].includes(status) || (!allowBilling && status === "ready for billing")) {
    throw new Error("This table order is closed for changes");
  }
}

function cancellationDetails({ reason, cancelledAt, actor = "", physicallyUsed = false } = {}) {
  const cleanReason = String(reason || "").trim();
  if (cleanReason.length < 5 || cleanReason.length > 180) throw new RangeError("Cancellation reason must contain 5 to 180 characters");
  if (typeof cancelledAt !== "string" || !cancelledAt.trim()) throw new TypeError("Cancellation time is required");
  return { reason: cleanReason, actor: String(actor || ""), createdAt: cancelledAt, physicallyUsed: Boolean(physicallyUsed) };
}

function cancellationId(order, details, lineId, requestedId) {
  return requestedId ? String(requestedId) : `${order.id}:cancel:${details.createdAt}:${lineId || "bill"}:${(order.cancellations || []).length}`;
}

export function createTableKotBatch(order, { id, sentAt } = {}) {
  const normalized = normalizeTableOrder(order);
  requireUnpaid(normalized, false);
  const kotItems = normalized.items.map((item) => ({
    ...item,
    qty: Math.max(0, positive(item.qty) - (normalized.kotQuantities[item.lineId] || 0)),
  })).filter((item) => item.qty > 0);
  if (!kotItems.length) return null;
  if (typeof id !== "string" || !id.trim() || typeof sentAt !== "string" || !sentAt.trim()) {
    throw new TypeError("KOT batch identifier and sent time are required");
  }
  const batches = Array.isArray(normalized.kotBatches) ? normalized.kotBatches : [];
  const kotIds = [...new Set([...(Array.isArray(normalized.kotIds) ? normalized.kotIds : []), ...(normalized.kotId ? [normalized.kotId] : [])])];
  if (kotIds.includes(id) || batches.some((batch) => batch.id === id)) throw new Error("This KOT batch has already been sent");
  const previousNumber = Math.max(0, Math.floor(positive(normalized.kotBatchNumber)), kotIds.length, ...batches.map((batch) => Math.floor(positive(batch.number))), Object.values(normalized.kotQuantities).some((qty) => qty > 0) ? 1 : 0);
  const number = previousNumber + 1;
  const batch = { id, number, kind: previousNumber ? "add-on" : "initial", orderNumber: normalized.orderNumber || "", sentAt, items: kotItems.map((item) => ({ ...item })) };
  return {
    order: {
      ...normalized,
      ...tableOrderTotals(normalized.items),
      kotBatches: [...batches, batch],
      kotIds: [...kotIds, id],
      kotId: id,
      kotQuantities: Object.fromEntries(normalized.items.filter((item) => positive(item.qty) > 0).map((item) => [item.lineId, positive(item.qty)])),
      status: "KOT sent",
      kotSentAt: sentAt,
      updatedAt: sentAt,
      kotBatchNumber: number,
      kotIsAddon: batch.kind === "add-on",
    },
    kotItems,
    batch,
  };
}

export function cancelTableLine(order, lineId, options = {}) {
  const normalized = normalizeTableOrder(order);
  requireUnpaid(normalized);
  const details = cancellationDetails(options);
  const key = String(lineId);
  const item = normalized.items.find((entry) => entry.lineId === key);
  if (!item) throw new Error("Table order item was not found");
  const currentQty = positive(item.qty);
  const qty = options.qty === undefined ? currentQty : options.qty;
  if (!Number.isInteger(qty) || qty <= 0 || qty > currentQty) throw new RangeError("Cancellation quantity must be a positive integer within the ordered quantity");
  const sentQty = normalized.kotQuantities[key] || 0;
  const cancelledSentQty = Math.max(0, qty - (currentQty - sentQty));
  const remainingQty = currentQty - qty;
  const items = normalized.items.flatMap((entry) => entry.lineId !== key ? [entry] : remainingQty > 0 ? [{ ...entry, qty: remainingQty }] : []);
  const remainingSentQty = sentQty - cancelledSentQty;
  const credits = Object.entries(normalized.kotQuantities).filter(([entryKey]) => entryKey !== key);
  if (remainingSentQty > 0 && remainingQty > 0) credits.push([key, remainingSentQty]);
  const cancelledItem = { ...item, qty };
  const audit = { id: cancellationId(normalized, details, key, options.cancellationId), type: "item", orderNumber: normalized.orderNumber || "", lineId: key, productId: item.id, name: item.name, stockLineKey: item.stockLineKey || item.cartItemKey, notes: item.notes, qty, sentQty: cancelledSentQty, amount: amount(positive(item.price) * qty), ...details };
  return {
    order: {
      ...normalized,
      items,
      ...tableOrderTotals(items),
      kotQuantities: Object.fromEntries(credits),
      cancellations: [...(Array.isArray(normalized.cancellations) ? normalized.cancellations : []), audit],
      updatedAt: details.createdAt,
      ...(!items.length ? { status: "Cancelled", cancelReason: details.reason, cancelledAt: details.createdAt } : {}),
    },
    cancelledItem,
    kitchenItem: cancelledSentQty > 0 ? { ...item, qty: cancelledSentQty } : null,
  };
}

export function cancelTableBill(order, options = {}) {
  const normalized = normalizeTableOrder(order);
  requireUnpaid(normalized);
  const details = cancellationDetails(options);
  const cancelledItems = normalized.items.map((item) => ({ ...item }));
  const totals = tableOrderTotals(cancelledItems);
  const kitchenItems = cancelledItems.map((item) => ({ ...item, qty: normalized.kotQuantities[item.lineId] || 0 })).filter((item) => item.qty > 0);
  const audit = { id: cancellationId(normalized, details, "", options.cancellationId), type: "order", orderNumber: normalized.orderNumber || "", qty: totals.itemCount, amount: totals.subtotal, items: cancelledItems.map((item) => ({ ...item })), kitchenItems, ...details };
  return {
    order: {
      ...normalized,
      items: [],
      itemCount: 0,
      subtotal: 0,
      cancelledItems: [...(Array.isArray(normalized.cancelledItems) ? normalized.cancelledItems : []), ...cancelledItems],
      kotQuantities: {},
      status: "Cancelled",
      cancelReason: details.reason,
      cancelledAt: details.createdAt,
      updatedAt: details.createdAt,
      cancellations: [...(Array.isArray(normalized.cancellations) ? normalized.cancellations : []), audit],
    },
    kitchenItems,
  };
}

// Rebuild paper notices from the saved cancellation, never from the remaining
// bill lines. This also makes reprinting safe after another edit or a reload.
export function buildTableCancellationKot(order, cancellation) {
  if (!cancellation) return null;
  const kitchenItems = cancellation.type === "item"
    ? [{ id: cancellation.productId, lineId: cancellation.lineId, name: cancellation.name, notes: cancellation.notes, qty: Number(cancellation.sentQty) }]
    : cancellation.type === "order" ? cancellation.kitchenItems || [] : [];
  const items = kitchenItems.filter((item) => Number(item.qty) > 0).map((item) => ({ ...item }));
  if (!items.length) return null;
  return {
    ...order,
    orderNumber: cancellation.orderNumber || order.orderNumber,
    kotIsCancellation: true,
    kotIsAddon: false,
    kotIsReprint: false,
    kotCancellationId: cancellation.id,
    kotCancellationType: cancellation.type,
    kotCancellationReason: cancellation.reason,
    kotCancelledAt: cancellation.createdAt,
    kotCancelledBy: cancellation.actor,
    kotPrintItems: items,
  };
}

export function tableLineBatchLabel(order, item) {
  const normalized = normalizeTableOrder(order);
  const sourceIndex = (order.items || []).indexOf(item);
  const key = getTableLineKey(item);
  const line = normalized.items.find((entry) => entry.lineId === key)
    || (sourceIndex >= 0 ? normalized.items[sourceIndex] : null)
    || normalized.items.find((entry) => String(entry.id) === String(item.id) && entry.notes === noteText(item.notes));
  if (!line) return "Not sent";
  const batches = Array.isArray(normalized.kotBatches) ? normalized.kotBatches : [];
  const batch = batches.find((entry) => (entry.items || []).some((snapshot) => snapshot.lineId
    ? String(snapshot.lineId) === line.lineId
    : String(snapshot.id) === String(line.id) && noteText(snapshot.notes) === line.notes));
  if (batch) return batch.kind === "add-on" ? `Add-on ${Math.max(1, positive(batch.number) - 1)}` : "Original order";
  return normalized.kotQuantities[line.lineId] > 0 ? "Original order" : "Not sent";
}
