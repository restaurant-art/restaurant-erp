export function createInventoryStockIndex(items) {
  const byId = new Map(), stockByParent = new Map(), firstChildReorder = new Map();
  for (const item of items) {
    byId.set(item.id, item);
    const parentId = item.parentProductId || item.id;
    stockByParent.set(parentId, (stockByParent.get(parentId) || 0) + Number(item.stock || 0));
    if (item.parentProductId && !firstChildReorder.has(item.parentProductId)) firstChildReorder.set(item.parentProductId, item.reorder);
  }
  return { byId, stockByParent, firstChildReorder };
}

export function inventoryProductStock(item, items, index) {
  if (index) {
    const parent = item.parentProductId ? index.byId.get(item.parentProductId) : item;
    return parent ? index.stockByParent.get(parent.id) || 0 : Number(item.stock || 0);
  }
  const parent = item.parentProductId ? items.find((entry) => entry.id === item.parentProductId) : item;
  const linked = parent ? items.filter((entry) => entry.id === parent.id || entry.parentProductId === parent.id) : [item];
  return linked.reduce((total, entry) => total + Number(entry.stock || 0), 0);
}

export function inventoryReorderLevel(item, items, index) {
  const parent = item.parentProductId ? (index ? index.byId.get(item.parentProductId) : items.find((entry) => entry.id === item.parentProductId)) : item;
  const ownReorder = parent?.reorder;
  const legacyReorder = parent && (index ? index.firstChildReorder.get(parent.id) : items.find((entry) => entry.parentProductId === parent.id)?.reorder);
  return Number(ownReorder !== '' && ownReorder != null && Number(ownReorder) > 0 ? ownReorder : legacyReorder ?? ownReorder ?? item.reorder ?? 0);
}

export function inventoryStockStatus(item, items, index) {
  const stock = inventoryProductStock(item, items, index);
  const reorder = inventoryReorderLevel(item, items, index);
  if (stock <= reorder) return 'Low stock';
  if (reorder > 0 && stock <= reorder * 1.25) return 'Watch';
  return 'Healthy';
}

export function inventoryStockAlert(item, items, index) {
  if (item.parentProductId || item.status === 'Inactive') return null;
  if (inventoryProductStock(item, items, index) <= 0) return 'Out of stock';
  return inventoryStockStatus(item, items, index) === 'Low stock' ? 'Low stock' : null;
}
