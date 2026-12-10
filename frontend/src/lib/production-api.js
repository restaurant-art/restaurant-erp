import { checkoutStockLocationName } from "./production-transport.js";
import { cloudRequestJson, syncLocalStateKeyToCloud } from "./cloud.js";
import { createProductionTransport, orderStockLines, stockLineKey, fulfillmentTargets, tableStockCancellations, groupStockItems } from "./production-transport.js";
export { orderStockLines, stockLineKey, tableStockItems, groupStockItems, tableStockCancellations } from "./production-transport.js";

export const kitchenPath = (storeId, suffix = "") => `/api/production/${encodeURIComponent(storeId)}/${suffix}`;

async function request(path, options = {}) {
  const response = await cloudRequestJson(path, options);
  const body = await response.json();
  if (!response.ok) {
    const detail = body?.error || body?.detail || (Array.isArray(body) ? body.join(" ") : JSON.stringify(body));
    const error = new Error(detail || "Production request failed");
    error.status = response.status;
    throw error;
  }
  return body;
}

export const loadKitchen = (storeId, order = "") => request(kitchenPath(storeId, order ? `?order=${encodeURIComponent(order)}` : ""));
export const loadBranchTransfers = (storeId, destination, signal) => request(
  kitchenPath(storeId, `branch-transfers/?destination=${encodeURIComponent(destination)}`), { signal });

export const branchTransferTransport = createProductionTransport({
  storage: window.localStorage,
  async send(storeId, command, data, key) {
    const result = await request(kitchenPath(storeId, "branch-transfers/"), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, key }),
    });
    for (const id of [storeId, data.destination]) {
      window.dispatchEvent(new CustomEvent("uvpro-kitchen-updated", { detail: { storeId: id } }));
      await syncLocalStateKeyToCloud(`vestora-inventory-${id}`).catch(() => {});
    }
    return result;
  },
});
const checkoutStock = (storeId, order = "") => request(kitchenPath(storeId, `?view=checkout&order=${encodeURIComponent(order)}`));
export const loadKitchenReport = (storeId, day, batch = "") => request(kitchenPath(storeId, `reports/?date=${encodeURIComponent(day)}${batch ? `&batch=${encodeURIComponent(batch)}` : ""}`));
export function loadProductAdjustments(storeId, productId, before) {
  return loadProductHistoryPage("stock-adjustments", storeId, productId, before);
}

export function loadProductChanges(storeId, productId, before, latest) {
  return loadProductHistoryPage("product-history", storeId, productId, before, latest);
}

function loadProductHistoryPage(path, storeId, productId, before, latest) {
  const query = new URLSearchParams({ product: String(productId) });
  if (before) query.set("before", String(before));
  if (latest) query.set("latest", "1");
  return request(kitchenPath(storeId, `${path}/?${query}`));
}

export const loadBatchProfit = (storeId, day) => request(kitchenPath(storeId, `reports/?view=batch-profit&date=${encodeURIComponent(day)}`));
export const loadPostedSaleCosts = (storeId, references) => request(kitchenPath(storeId, "sale-costs/"), {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ references }),
});
export const setupKitchen = (storeId, branch) => request(kitchenPath(storeId, "setup/"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branch }) });
export async function kitchenCommand(storeId, command, data, key = crypto.randomUUID(), preview = false) {
  const result = await request(kitchenPath(storeId, "command/"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command, data, key, preview }) });
  if (!preview) {
    window.dispatchEvent(new CustomEvent("uvpro-kitchen-updated", { detail: { storeId } }));
    if (result.effects?.length || ["product", "product_import", "product_status", "repack"].includes(command)) {
      // The command response already confirms the authoritative stock write.
      // Checkout must not wait for the separate inventory display projection.
      const inventoryRefresh = syncLocalStateKeyToCloud(`vestora-inventory-${storeId}`).catch(() => {});
      if (!["confirm", "fulfill"].includes(command)) await inventoryRefresh;
    }
  }
  return result;
}

// Confirmation is online and server-authoritative. No optimistic stock changes
// enter the generic offline shared-state queue. Retrying preserves the key/body.
const transport = createProductionTransport({ storage: window.localStorage, send: kitchenCommand });
export async function reliableKitchenCommand(storeId, command, data, logicalKey) {
  return transport.execute(storeId, command, data, logicalKey);
}
export const pendingKitchenCommand = (storeId, logicalKey) => transport.pending(storeId, logicalKey);
export const resumeKitchenCommand = (storeId, logicalKey) => transport.resume(storeId, logicalKey);

export async function confirmKitchenOrder(storeId, order) {
  const retail = order.salesChannel === "Supermarket POS";
  const pending = transport.pending(storeId, `confirm:${order.id}`);
  if (pending) {
    const previous = pending.data.lines.map(({ key, menu_key, quantity }) => ({ key, menu_key, quantity }));
    const next = orderStockLines(order.items).map(({ key, menu_key, quantity }) => ({ key, menu_key, quantity }));
    if (JSON.stringify(previous) !== JSON.stringify(next)) throw new Error("Retry the original confirmed quantities before changing this order.");
    return transport.resume(storeId, `confirm:${order.id}`);
  }
  const workspace = await checkoutStock(storeId, order.id);
  if (!workspace.enabled) return null;
  const existing = workspace.orders.find((entry) => entry.reference === order.id);
  const location = existing?.location || order.stockLocation || workspace.locations.find((entry) => entry.name === checkoutStockLocationName(order))?.id;
  if (!location) throw new Error("Select a kitchen in Production setup before confirming orders.");
  const data = { reference: String(order.id), location, lines: orderStockLines(order.items, existing?.lines, retail) };
  return reliableKitchenCommand(storeId, "confirm", data, `confirm:${order.id}`);
}

export async function serveKitchenOrder(storeId, reference, items, source, expectedPrevious = null) {
  const workspace = await checkoutStock(storeId, reference);
  if (!workspace.enabled) return null;
  const order = workspace.orders.find((entry) => entry.reference === reference);
  if (!order) throw new Error("This order has no confirmed stock snapshot. Confirm its KOT first; historic bills are not replayed.");
  const targets = fulfillmentTargets(items, order.lines);
  return reliableKitchenCommand(storeId, "fulfill", { reference, targets, source,
    ...(expectedPrevious ? { expected_previous: expectedPrevious } : {}) }, `serve:${source}`);
}

export async function cancelKitchenOrder(storeId, order, reason, item = null, physicallyUsed = false, plannedOrder = null, approvalToken, voidTarget) {
  const logicalKey = `cancel:${order.id}:${item ? stockLineKey(item) : "all"}`;
  if (transport.pending(storeId, logicalKey)) return transport.resume(storeId, logicalKey);
  const workspace = await checkoutStock(storeId, order.id);
  if (!workspace.enabled) return null;
  const confirmed = workspace.orders.find((entry) => entry.reference === order.id);
  if (!confirmed) return null; // unconfirmed draft
  if (plannedOrder) {
    const cancellations = tableStockCancellations(plannedOrder);
    const known = new Set(confirmed.lines.map((line) => line.key));
    const targets = (used) => Object.fromEntries(groupStockItems(cancellations.filter((entry) => entry.physicallyUsed === used))
      .filter((entry) => known.has(stockLineKey(entry)))
      .map((entry) => [stockLineKey(entry), String(entry.qty)]));
    const cancelTargets = targets(false);
    const usedTargets = targets(true);
    if (!Object.keys(cancelTargets).length && !Object.keys(usedTargets).length) return null;
    return reliableKitchenCommand(storeId, "cancel", { reference: String(order.id), reason, approvalToken, voidTarget,
      disposition: physicallyUsed ? "waste" : "no_return", cancel_targets: cancelTargets, used_targets: usedTargets }, logicalKey);
  }
  return reliableKitchenCommand(storeId, "cancel", { reference: String(order.id), reason, approvalToken, voidTarget,
    disposition: physicallyUsed ? "waste" : "no_return", ...(item ? { line: stockLineKey(item) } : {}),
    ...(physicallyUsed ? { used_targets: Object.fromEntries((item ? [item] : order.items).map((i) => [stockLineKey(i), String(i.qty)])) } : {}) }, logicalKey);
}

export async function postKitchenPurchase(storeId, payload) {
  const workspace = await checkoutStock(storeId);
  if (!workspace.enabled) return false;
  await syncLocalStateKeyToCloud(`vestora-purchase-drafts-${storeId}`);
  const location = workspace.locations.find((l) => l.name === "Main store")?.id;
  if (!location) throw new Error("Configure the Main store receipt location in Production setup.");
  const result = transport.pending(storeId, `purchase:${payload.source}`)
    ? await transport.resume(storeId, `purchase:${payload.source}`)
    : await reliableKitchenCommand(storeId, "purchase", { ...payload, location }, `purchase:${payload.source}`);
  await Promise.all(["inventory", "inventory-transactions", "purchase-drafts"].map((prefix) => syncLocalStateKeyToCloud(`vestora-${prefix}-${storeId}`)));
  return result;
}

export async function postKitchenPurchaseReturn(storeId, payload) {
  const workspace = await checkoutStock(storeId);
  if (!workspace.enabled) return false;
  const location = workspace.locations.find((l) => l.name === "Main store")?.id;
  if (!location) throw new Error("Configure the Main store return location in Production setup.");
  let result;
  try {
    result = await reliableKitchenCommand(storeId, "purchase_return", { ...payload, location }, `return:${payload.source}`);
  } catch (error) {
    // Only a rejected command is safe to edit. A failed refresh after posting
    // must retain recovery so that retrying cannot deduct stock twice.
    error.returnRejected = error.status >= 400 && error.status < 500 && error.status !== 409;
    throw error;
  }
  await Promise.all(["inventory", "inventory-transactions"].map((prefix) => syncLocalStateKeyToCloud(`vestora-${prefix}-${storeId}`)));
  return result;
}

export async function postBulkRepack(storeId, location, direction, lines, reason = "") {
  const logicalKey = `bulk-repacking:${direction}`;
  const result = transport.pending(storeId, logicalKey)
    ? await transport.resume(storeId, logicalKey)
    : await reliableKitchenCommand(storeId, "repack", { location, direction, lines, reason }, logicalKey);
  await syncLocalStateKeyToCloud(`vestora-inventory-transactions-${storeId}`).catch(() => {});
  return result;
}
