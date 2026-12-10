import { unitLabel } from "./unit-display.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, CircleCheck, ClipboardList, PackageSearch, Pencil, Plus, ReceiptText, RotateCcw, Save, Search, Send, Trash2, X } from "lucide-react";
import { nextPurchaseOrderNumber, normalizePurchaseRate, purchaseOrderLineAmounts, purchaseOrdersForVendor, purchaseOrderTotals, recallPurchaseOrderLines } from "./purchase-orders.js";
import { PurchaseItemPicker } from "./purchase-item-picker.jsx";
import { PurchaseGstSelect } from "./purchase-gst-select.jsx";
import { purchaseBatchFields, purchaseItemOptions } from "./purchase-batches.js";
import { handlePurchaseArrowNavigation, purchaseEditableFields } from "./purchase-keyboard.js";
import { PurchaseOrderVendorPicker } from "./purchase-order-vendor-picker.jsx";
import { ProductViewControls } from "./product-view-controls.jsx";
import { PURCHASE_ORDER_COLUMNS, PURCHASE_ORDER_COLUMN_GROUPS, PURCHASE_ORDER_FILTER_FIELDS, PURCHASE_ORDER_SORT_GROUPS, filterAndSortPurchaseOrders, purchaseOrderFilterValue, purchaseOrderHiddenColumns } from "./purchase-order-view.js";
import "./purchase-orders.css";

const emptyLine = () => ({ id: crypto.randomUUID(), itemId: "", itemName: "", sku: "", hsnCode: "", unit: "pcs", quantity: "", unitCost: "", discountPercent: "0", gstRate: "5" });
const gstRates = [0, 3, 5, 12, 18, 28];

export function PurchaseOrdersWorkspace({ orders = [], setOrders, vendors = [], items = [], canManage, notify, formatMoney, today, onCreatePurchase, getLastPurchaseCost, onProductEditor }) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState({});
  const [sort, setSort] = useState("default");
  const [hiddenColumns, setHiddenColumns] = useState(() => {
    try { return purchaseOrderHiddenColumns(JSON.parse(localStorage.getItem("purchase-orders-hidden-columns"))); }
    catch { return purchaseOrderHiddenColumns(null); }
  });
  useEffect(() => {
    try { localStorage.setItem("purchase-orders-hidden-columns", JSON.stringify(hiddenColumns)); } catch { /* Column preferences are optional. */ }
  }, [hiddenColumns]);
  const [recallOrderId, setRecallOrderId] = useState("");
  const [recallOpen, setRecallOpen] = useState(false);
  const itemRefs = useRef(new Map());
  const pendingItemFocus = useRef(null);
  const [draft, setDraft] = useState(() => ({ vendor: "", orderDate: today, expectedDate: "", reference: "", notes: "", status: "Draft", lines: [emptyLine()] }));
  useEffect(() => {
    const input = itemRefs.current.get(pendingItemFocus.current);
    if (!input) return;
    pendingItemFocus.current = null;
    input.focus();
  }, [draft.lines]);
  const products = useMemo(() => items.filter((item) => item.status !== "Inactive" && !item.parentProductId && !item.productEanMrpBatch), [items]);
  const totals = purchaseOrderTotals(draft.lines);
  const vendorOrders = useMemo(() => purchaseOrdersForVendor(orders, draft.vendor, editingId), [orders, draft.vendor, editingId]);
  const visibleOrders = filterAndSortPurchaseOrders(orders, { query, filters, sort, today });
  const visibleColumns = PURCHASE_ORDER_COLUMNS.filter(([key]) => !hiddenColumns.includes(key));
  const showColumn = (key) => !hiddenColumns.includes(key);
  const orderMoney = (value) => value === null || value === undefined ? "—" : formatMoney(value);
  const committedValue = orders.filter((order) => !["Draft", "Cancelled"].includes(order.status)).reduce((sum, order) => sum + Number(order.total || 0), 0);
  const draftCount = orders.filter((order) => order.status === "Draft").length;
  const hasFilters = Boolean(query || Object.values(filters).some(Boolean));
  const clearFilters = () => { setQuery(""); setFilters({}); };

  const resetForm = () => {
    setFormOpen(false);
    setEditingId("");
    setRecallOrderId("");
    setRecallOpen(false);
    setDraft({ vendor: "", orderDate: today, expectedDate: "", reference: "", notes: "", status: "Draft", lines: [emptyLine()] });
  };
  const openCreate = () => {
    if (!canManage) return notify("Only an administrator can manage purchase orders");
    setEditingId("");
    setRecallOrderId("");
    setRecallOpen(false);
    setDraft({ vendor: "", orderDate: today, expectedDate: "", reference: "", notes: "", status: "Draft", lines: [emptyLine()] });
    setFormOpen(true);
  };
  const openEdit = (order) => {
    if (!canManage) return notify("Only an administrator can manage purchase orders");
    if (order.status !== "Draft") return notify("Only draft purchase orders can be edited");
    setEditingId(order.id);
    setRecallOrderId("");
    setRecallOpen(false);
    setDraft({
      vendor: order.vendor || "", orderDate: order.orderDate || today, expectedDate: order.expectedDate || "",
      reference: order.reference || "", notes: order.notes || "", status: order.status || "Draft",
      lines: (order.lines || []).map((line) => ({ ...line, id: line.id || crypto.randomUUID(), quantity: String(line.quantity ?? ""), unitCost: normalizePurchaseRate(line.unitCost), discountPercent: String(line.discountPercent ?? 0), gstRate: String(line.gstRate ?? 0) })),
    });
    setFormOpen(true);
  };
  const updateLine = (lineId, patch) => setDraft((current) => ({ ...current, lines: current.lines.map((line) => line.id === lineId ? { ...line, ...patch } : line) }));
  const addLine = () => {
    const line = emptyLine();
    pendingItemFocus.current = line.id;
    setDraft((current) => ({ ...current, lines: [...current.lines, line] }));
  };
  const recallPreviousOrder = () => {
    const previousOrder = vendorOrders.find((order) => order.id === recallOrderId);
    if (!previousOrder) return notify("Select a previous purchase order to recall");
    const recalledLines = recallPurchaseOrderLines(previousOrder);
    if (!recalledLines.length) return notify(`${previousOrder.poNumber} has no items to recall`);
    setDraft((current) => ({ ...current, lines: [
      ...current.lines.filter((line) => line.itemId || String(line.quantity ?? "").trim() || String(line.unitCost ?? "").trim()),
      ...recalledLines,
    ] }));
    setRecallOpen(false);
    setRecallOrderId("");
    pendingItemFocus.current = recalledLines[0].id;
    notify(`${previousOrder.poNumber} recalled · ${recalledLines.length} item${recalledLines.length === 1 ? "" : "s"} added`);
  };
  const handleFormEnterNavigation = (event) => {
    if (event.key !== "Enter" || event.nativeEvent?.isComposing) return;
    const target = event.target;
    const saveButton = target.closest("[data-purchase-order-save]");
    if (!target.matches('input, select, textarea, button[role="combobox"]') && !saveButton) return;
    event.preventDefault();
    if (event.repeat || saveButton) return;
    const form = event.currentTarget;
    // Searchable fields commit their selection before focus moves forward.
    window.requestAnimationFrame(() => {
      if (!form.isConnected || !target.isConnected) return;
      if (target.matches('.purchase-gst-trigger') && target.closest('[data-purchase-column="gst"]')) {
        const rows = Array.from(form.querySelectorAll('.purchase-order-line'));
        const row = target.closest('.purchase-order-line');
        const nextRow = rows[rows.indexOf(row) + 1];
        if (nextRow) nextRow.querySelector('[data-purchase-column="item"] input')?.focus();
        else addLine();
        return;
      }
      const fields = Array.from(form.querySelectorAll(purchaseEditableFields))
        .filter((field) => field.getClientRects().length > 0);
      const index = fields.indexOf(target);
      if (index < 0) return;
      (fields[index + 1] || form.querySelector("[data-purchase-order-save]"))?.focus();
    });
  };
  const chooseItem = (lineId, itemId, batch) => {
    const item = products.find((entry) => entry.id === itemId);
    updateLine(lineId, item ? {
      ...purchaseBatchFields(batch),
      itemId: item.id, itemName: item.name, sku: item.sku || "", hsnCode: item.hsnCode || "", unit: item.unit || "pcs",
      unitCost: normalizePurchaseRate(item.cost ?? item.price), gstRate: String(item.gstRate ?? 0),
    } : { ...purchaseBatchFields(), itemId: "", itemName: "", sku: "", hsnCode: "", unit: "pcs", unitCost: "", gstRate: "5" });
  };
  const editLineProduct = (line, edit) => {
    if (!canManage || !onProductEditor) return;
    onProductEditor(line, edit, {
      onSave: (product) => {
        const options = purchaseItemOptions([product]);
        const batch = (edit && options.find((option) => option.key === line.batchKey)) || options[0];
        updateLine(line.id, {
          ...purchaseBatchFields(batch), itemId: product.id, itemName: product.name,
          sku: product.sku || "", hsnCode: product.hsnCode || "", unit: product.unit || "pcs",
          unitCost: normalizePurchaseRate(product.cost ?? product.price), gstRate: String(product.gstRate ?? 0),
        });
      },
      onClose: () => window.requestAnimationFrame(() => itemRefs.current.get(line.id)?.focus()),
    });
  };
  const saveOrder = (event) => {
    event.preventDefault();
    if (!canManage) return notify("Only an administrator can manage purchase orders");
    const lines = draft.lines.filter((line) => line.itemId || Number(line.quantity || 0) || Number(line.unitCost || 0));
    if (!draft.vendor) return notify("Select a vendor");
    if (!lines.length || lines.some((line) => !line.itemId || Number(line.quantity || 0) <= 0 || Number(line.unitCost || 0) < 0)) return notify("Select an item and enter a valid quantity and rate for every line");
    const existing = orders.find((order) => order.id === editingId);
    const lineRecords = lines.map((line) => ({ ...line, quantity: Number(line.quantity), unitCost: Number(normalizePurchaseRate(line.unitCost)), discountPercent: Number(line.discountPercent || 0), gstRate: Number(line.gstRate || 0), ...purchaseOrderLineAmounts({ ...line, unitCost: normalizePurchaseRate(line.unitCost) }) }));
    const invoiceTotals = purchaseOrderTotals(lineRecords);
    const record = {
      ...(existing || {}),
      id: existing?.id || `PO-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      poNumber: existing?.poNumber || nextPurchaseOrderNumber(orders, draft.orderDate || today),
      vendor: draft.vendor,
      orderDate: draft.orderDate || today,
      expectedDate: draft.expectedDate,
      reference: draft.reference.trim(),
      notes: draft.notes.trim(),
      status: "Draft",
      lines: lineRecords,
      itemCount: lineRecords.length,
      ...invoiceTotals,
      updatedAt: new Date().toISOString(),
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    setOrders((current) => existing ? current.map((order) => order.id === existing.id ? record : order) : [record, ...current]);
    notify(existing ? `${record.poNumber} draft updated` : `${record.poNumber} saved as draft`);
    resetForm();
  };
  const updateOrderStatus = (order, status, message, timestampField) => {
    if (!canManage) return notify("Only an administrator can manage purchase orders");
    const now = new Date().toISOString();
    setOrders((current) => current.map((entry) => entry.id === order.id ? { ...entry, status, updatedAt: now, ...(timestampField ? { [timestampField]: now } : {}) } : entry));
    notify(`${order.poNumber} ${message}`);
  };
  const submitOrder = (order) => {
    if (order.status !== "Draft") return notify("Only draft purchase orders can be submitted");
    updateOrderStatus(order, "Submitted for approval", "submitted for approval", "submittedAt");
  };
  const approveOrder = (order) => {
    if (!["Submitted for approval", "Sent"].includes(order.status)) return notify("Submit the purchase order before approval");
    updateOrderStatus(order, "Approved", "approved", "approvedAt");
  };
  const returnOrderToDraft = (order) => {
    if (!["Submitted for approval", "Sent"].includes(order.status)) return notify("Only submitted purchase orders can return to draft");
    updateOrderStatus(order, "Draft", "returned to draft");
  };
  const deleteOrder = (order) => {
    if (order.status !== "Draft") return notify("Only draft purchase orders can be deleted");
    if (!window.confirm(`Delete ${order.poNumber}?`)) return;
    setOrders((current) => current.filter((entry) => entry.id !== order.id));
    notify(`${order.poNumber} deleted`);
  };
  const receiveOrder = (order) => {
    if (!["Approved", "Partially received"].includes(order.status)) return notify("Approve this purchase order before receiving it");
    onCreatePurchase?.(order);
  };

  return <section className="screen inventory-screen purchase-order-screen">
    <div className="purchase-order-hero">
      <div className="purchase-order-heading"><span className="purchase-order-heading-icon" aria-hidden="true"><ClipboardList size={25} /></span><div><span>Purchase / Procurement</span><h2>Purchase orders</h2><p>Plan supplier orders and track approvals, deliveries and receipts.</p></div></div>
      <button type="button" className="purchase-order-primary" onClick={openCreate}><Plus size={18} />Create purchase order</button>
    </div>
    <div className="purchase-order-metrics">
      <article><ClipboardList size={20} /><div><small>Total orders</small><strong>{orders.length}</strong><span>{draftCount} {draftCount === 1 ? "draft" : "drafts"}</span></div></article>
      <article><Send size={20} /><div><small>Open orders</small><strong>{orders.filter((order) => ["Submitted for approval", "Sent", "Approved", "Partially received"].includes(order.status)).length}</strong><span>Awaiting approval or receipt</span></div></article>
      <article><CircleCheck size={20} /><div><small>Closed</small><strong>{orders.filter((order) => order.status === "Closed").length}</strong><span>Completed orders</span></div></article>
      <article className="purchase-order-value-metric"><ReceiptText size={20} /><div><small>Committed value</small><strong>{formatMoney(committedValue)}</strong><span>Excludes drafts and cancelled</span></div></article>
    </div>

    <section className="panel purchase-order-panel">
      <div className="purchase-order-register-head"><div><h3>Order register</h3><p>Review supplier orders and follow their progress.</p></div><span className="purchase-order-count">{orders.length} {orders.length === 1 ? "order" : "orders"}</span></div>
      <div className="purchase-order-toolbar">
        <label className="purchase-order-search"><Search size={18} /><input aria-label="Search purchase orders" placeholder="Search PO number, vendor or reference" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <div className="purchase-order-results"><span role="status">{visibleOrders.length} of {orders.length} orders</span>{hasFilters && <button type="button" onClick={clearFilters}><X size={14} /> Clear filters</button>}</div>
      </div>
      <div className="purchase-order-view-controls"><ProductViewControls title="Purchase orders" viewLabel="PURCHASE VIEW" tableLabel="purchase order table" sortSubject="purchase orders"
        products={orders} filters={filters} onFiltersChange={setFilters} filterValue={(order, field) => purchaseOrderFilterValue(order, field, today)}
        filterFields={PURCHASE_ORDER_FILTER_FIELDS} filterGroupLabel="Purchase details" includeStockFilters={false}
        sort={sort} onSortChange={setSort} sortGroups={PURCHASE_ORDER_SORT_GROUPS}
        columns={PURCHASE_ORDER_COLUMNS} columnGroups={PURCHASE_ORDER_COLUMN_GROUPS} hiddenColumns={hiddenColumns}
        onColumnsChange={(value) => setHiddenColumns(purchaseOrderHiddenColumns(value))} /></div>

      {formOpen && <div className="purchase-entry-modal-backdrop purchase-order-modal-backdrop" role="presentation">
      <form className="purchase-order-form purchase-entry-modal purchase-order-modal" role="dialog" aria-modal="true" aria-labelledby="purchase-order-dialog-title" onSubmit={(event) => event.preventDefault()} onKeyDownCapture={handleFormEnterNavigation} onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); resetForm(); return; } handlePurchaseArrowNavigation(event, { rowSelector: ".purchase-order-line", gridSelector: ".purchase-order-line" }); }}>
        <div className="purchase-order-form-head"><div className="purchase-order-form-heading"><span className="purchase-order-form-icon" aria-hidden="true"><ClipboardList size={24} /></span><div><span className="purchase-order-form-eyebrow">Purchase / {editingId ? "Edit draft" : "New order"}</span><h3 id="purchase-order-dialog-title">{editingId ? orders.find((order) => order.id === editingId)?.poNumber : "Create purchase order"}</h3><p>Plan your supplier delivery, item quantities and purchase rates.</p></div></div><div className="purchase-order-header-actions"><span className="purchase-order-draft-badge">Draft</span><button type="button" className="purchase-order-close" title="Close purchase order form" aria-label="Close purchase order form" onClick={resetForm}><X size={19} /></button></div></div>
        <div className="purchase-order-form-body">
        <section className="purchase-order-details" aria-label="Supplier and delivery details">
        <div className="purchase-order-section-heading"><CalendarClock size={17} /><strong>Supplier & delivery</strong><span>Order details</span></div>
        <div className="purchase-order-meta">
          <label className="purchase-order-vendor-field">Vendor<PurchaseOrderVendorPicker vendors={vendors} value={draft.vendor} onChange={(vendor) => { setRecallOrderId(""); setDraft((current) => ({ ...current, vendor })); }} /></label>
          <label>Order date<input type="date" value={draft.orderDate} onChange={(event) => setDraft((current) => ({ ...current, orderDate: event.target.value }))} required /></label>
          <label>Expected delivery<input type="date" min={draft.orderDate || today} value={draft.expectedDate} onChange={(event) => setDraft((current) => ({ ...current, expectedDate: event.target.value }))} /></label>
          <label className="purchase-order-reference">Supplier reference<input value={draft.reference} onChange={(event) => setDraft((current) => ({ ...current, reference: event.target.value }))} placeholder="Quotation or reference" /></label>
          <label className="purchase-order-notes">Notes<input value={draft.notes} onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))} placeholder="Delivery or purchase notes" /></label>
        </div>
        </section>
        <div className="purchase-order-lines-head"><div><strong>Ordered items <small className="purchase-order-line-count">{draft.lines.length} {draft.lines.length === 1 ? "line" : "lines"}</small></strong><span>Rates exclude GST. Use Enter, Tab or arrow keys to move between cells. Enter on the last row’s GST adds a new line.</span></div><div className="purchase-order-lines-actions"><button type="button" aria-expanded={recallOpen} aria-controls="purchase-order-recall-panel" onClick={() => setRecallOpen((open) => !open)}><RotateCcw size={16} />Recall previous order</button><button type="button" onClick={addLine}><Plus size={16} />Add item</button></div></div>
        {recallOpen && <section id="purchase-order-recall-panel" className="purchase-order-recall" aria-label="Recall previous purchase order">
          <div><strong>Recall previous order</strong><span>{draft.vendor ? `Add items from an earlier order for ${draft.vendor}.` : "Choose a vendor first to see its previous orders."}</span></div>
          {draft.vendor && (vendorOrders.length ? <div className="purchase-order-recall-controls"><select aria-label="Previous purchase order" value={recallOrderId} onChange={(event) => setRecallOrderId(event.target.value)}><option value="">Select previous purchase order</option>{vendorOrders.map((order) => <option key={order.id} value={order.id}>{order.poNumber} · {order.orderDate || "No date"} · {order.itemCount || order.lines.length} items · {formatMoney(order.total || 0)} · {order.status}</option>)}</select><button type="button" disabled={!recallOrderId} onClick={recallPreviousOrder}><RotateCcw size={16} />Add recalled items</button></div> : <span className="purchase-order-recall-empty">No previous purchase orders found for this vendor.</span>)}
        </section>}
        <div className="purchase-order-lines" role="region" aria-label="Ordered items spreadsheet" tabIndex={0}>
          <table className="purchase-order-sheet" aria-label="Ordered items">
            <colgroup><col className="po-col-number" /><col className="po-col-item" /><col className="po-col-unit" /><col className="po-col-quantity" /><col className="po-col-rate" /><col className="po-col-discount" /><col className="po-col-gst" /><col className="po-col-cost" /><col className="po-col-total" /><col className="po-col-action" /></colgroup>
            <thead><tr><th scope="col">#</th><th scope="col">Item</th><th scope="col">Unit</th><th scope="col">Quantity</th><th scope="col">Rate / unit<small>Excl. GST</small></th><th scope="col">Disc. %</th><th scope="col">GST %</th><th scope="col">Last purchase cost<small>Net · excl. GST</small></th><th scope="col">Line total<small>Incl. GST</small></th><th scope="col"><span className="purchase-order-sr-only">Actions</span></th></tr></thead>
            <tbody>{draft.lines.map((line, index) => { const lineHasInput = Boolean(line.itemId || String(line.quantity ?? "").trim() || String(line.unitCost ?? "").trim()); const amounts = purchaseOrderLineAmounts(line); const selectedItem = products.find((item) => item.id === line.itemId); const lastPurchaseCost = selectedItem ? getLastPurchaseCost?.(selectedItem) ?? null : null; return <tr className="purchase-order-line" key={line.id}>
              <td className="purchase-order-line-number">{index + 1}</td>
              <td data-purchase-column="item"><div className="purchase-order-item-field"><PurchaseItemPicker items={products} value={line.itemId} batchKey={line.batchKey} lineNumber={index + 1} allowCreate={false} required={lineHasInput} inputRef={(element) => { if (element) itemRefs.current.set(line.id, element); else itemRefs.current.delete(line.id); }} onSelect={(itemId, batch) => chooseItem(line.id, itemId, batch)} /><small>{[line.sku ? `SKU ${line.sku}` : "Choose from Product Master", line.batchLabel, line.batchBarcode ? `EAN ${line.batchBarcode}` : "", line.batchMrp !== "" && line.batchMrp != null ? `MRP ${formatMoney(Number(line.batchMrp))}` : ""].filter(Boolean).join(" · ")}</small>{onProductEditor && <div className="purchase-order-product-actions"><button type="button" disabled={!canManage || !selectedItem} aria-label={"Edit product on line " + (index + 1)} onClick={() => editLineProduct(line, true)}><Pencil size={13} /> Edit product</button><button type="button" disabled={!canManage} aria-label={"Add product on line " + (index + 1)} onClick={() => editLineProduct(line, false)}><Plus size={13} /> Add product</button></div>}</div></td>
              <td><span className="purchase-order-unit">{unitLabel(line.unit)}</span></td>
              <td data-purchase-column="quantity"><input aria-label={`Quantity ${index + 1}`} type="number" min="0.001" step="0.001" value={line.quantity} onChange={(event) => updateLine(line.id, { quantity: event.target.value })} required={lineHasInput} /></td>
              <td data-purchase-column="rate"><input aria-label={`Rate ${index + 1}`} type="number" min="0" step="0.0001" value={line.unitCost} onChange={(event) => updateLine(line.id, { unitCost: event.target.value })} onBlur={(event) => updateLine(line.id, { unitCost: normalizePurchaseRate(event.target.value) })} required={lineHasInput} /><small className="purchase-order-cell-unit">/ {unitLabel(line.unit)}</small></td>
              <td data-purchase-column="discount"><input aria-label="Discount %" type="number" min="0" max="100" step="0.01" value={line.discountPercent} onChange={(event) => updateLine(line.id, { discountPercent: event.target.value })} /></td>
              <td data-purchase-column="gst"><PurchaseGstSelect rates={gstRates} value={line.gstRate} onChange={(gstRate) => updateLine(line.id, { gstRate })} /></td>
              <td className="purchase-order-last-cost"><strong>{lastPurchaseCost === null ? "—" : formatMoney(lastPurchaseCost)}</strong>{lastPurchaseCost !== null && <small>/ {unitLabel(selectedItem?.unit || line.unit)}</small>}</td>
              <td className="purchase-order-line-total"><strong>{formatMoney(amounts.total)}</strong><small>GST {formatMoney(amounts.gst)}</small></td>
              <td><button type="button" className="purchase-order-remove" title={`Remove item ${index + 1}`} aria-label={`Remove item ${index + 1}`} disabled={draft.lines.length === 1} onClick={() => setDraft((current) => ({ ...current, lines: current.lines.filter((entry) => entry.id !== line.id) }))}><Trash2 size={17} /></button></td>
            </tr>; })}</tbody>
          </table>
        </div>
        </div>
        <div className="purchase-order-form-footer"><div className="purchase-order-totals"><span>Subtotal <strong>{formatMoney(totals.subtotal)}</strong></span><span>Discount <strong>{formatMoney(totals.discount)}</strong></span><span>GST <strong>{formatMoney(totals.gst)}</strong></span><span className="grand">Order total <strong>{formatMoney(totals.total)}</strong></span></div><div><button type="button" onClick={resetForm}>Cancel</button><button type="button" className="purchase-order-primary" data-purchase-order-save onClick={(event) => { if (event.currentTarget.form.reportValidity()) saveOrder(event); }}><Save size={17} />{editingId ? "Update draft" : "Save draft"}</button></div></div>
      </form>
      </div>}

      {visibleOrders.length > 0 ? <div className="purchase-order-table-wrap"><table className="purchase-order-table" style={{ "--purchase-order-column-count": visibleColumns.length }}><thead><tr>{visibleColumns.map(([key, label]) => <th key={key} scope="col" className={["subtotal", "discount", "gst", "total"].includes(key) ? "purchase-order-amount" : ""}>{label}</th>)}</tr></thead><tbody>
        {visibleOrders.map((order) => <tr key={order.id}>
          {showColumn("poNumber") && <td className="purchase-order-po-cell"><strong>{order.poNumber}</strong></td>}
          {showColumn("orderDate") && <td className="purchase-order-date">{order.orderDate || "—"}</td>}
          {showColumn("vendor") && <td><strong>{order.vendor}</strong></td>}
          {showColumn("itemCount") && <td>{order.itemCount ?? order.lines?.length ?? 0}</td>}
          {showColumn("expectedDate") && <td className="purchase-order-date">{order.expectedDate || "—"}</td>}
          {showColumn("subtotal") && <td className="purchase-order-amount">{orderMoney(order.subtotal)}</td>}
          {showColumn("discount") && <td className="purchase-order-amount">{orderMoney(order.discount)}</td>}
          {showColumn("gst") && <td className="purchase-order-amount">{orderMoney(order.gst)}</td>}
          {showColumn("total") && <td className="purchase-order-amount"><strong>{orderMoney(order.total)}</strong></td>}
          {showColumn("status") && <td><span className={`purchase-order-status ${String(order.status).toLowerCase().replaceAll(" ", "-")}`}>{order.status}</span></td>}
          {showColumn("reference") && <td>{order.reference || "—"}</td>}
          {showColumn("notes") && <td>{order.notes || "—"}</td>}
          {showColumn("actions") && <td><div className="purchase-order-actions">{order.status === "Draft" && <><button type="button" title={`Edit ${order.poNumber}`} aria-label={`Edit ${order.poNumber}`} onClick={() => openEdit(order)}><Pencil size={16} /></button><button type="button" className="submit" onClick={() => submitOrder(order)}><Send size={16} />Submit</button><button type="button" className="delete" title={`Delete ${order.poNumber}`} aria-label={`Delete ${order.poNumber}`} onClick={() => deleteOrder(order)}><Trash2 size={16} /></button></>}{["Submitted for approval", "Sent"].includes(order.status) && <><button type="button" className="approve" onClick={() => approveOrder(order)}><CircleCheck size={16} />Approve</button><button type="button" className="return-draft" onClick={() => returnOrderToDraft(order)}><RotateCcw size={16} />Return to draft</button></>}{["Approved", "Partially received"].includes(order.status) && <button type="button" className="receive" onClick={() => receiveOrder(order)}><ReceiptText size={16} />Receive</button>}</div></td>}
        </tr>)}
      </tbody></table></div> : <div className="purchase-order-empty"><span className="purchase-order-empty-icon" aria-hidden="true"><PackageSearch size={29} /></span><h4>{orders.length ? "No matching purchase orders" : "Your purchase orders start here"}</h4><p>{orders.length ? "Try another vendor, PO number or status to find your order." : "Create your first order to plan a supplier delivery and track it through approval."}</p>{orders.length ? <button type="button" className="purchase-order-empty-reset" onClick={clearFilters}><RotateCcw size={15} /> Clear filters</button> : canManage && <button type="button" className="purchase-order-primary" onClick={openCreate}><Plus size={16} /> Create first purchase order</button>}</div>}
    </section>
  </section>;
}
