import { buildPurchasePayables } from "./vendor-settlements.js";
import { purchaseOrderTotals } from "./purchase-orders.js";
import { unitLabel } from "./unit-display.js";

export const purchasingReportCatalog = [
  ["Purchase register", "Approved invoices, bill totals, return credits, payments and balances."],
  ["Purchase return register", "Posted supplier returns with original invoice and credit value."],
  ["Item-wise purchases", "Invoice item quantities, units, rates and purchase values."],
  ["Item-wise purchase returns", "Returned items, units, tax credits and return values."],
  ["Vendor-wise purchases", "Purchases and related return credits grouped by supplier."],
  ["Purchase order register", "Purchase orders with vendor, delivery date, status and value."],
  ["Pending purchase order items", "Outstanding quantities on approved and partially received orders."],
  ["Purchase drafts & approvals", "Purchase entries still in draft or awaiting approval."],
  ["Goods receipt register", "GRN proof of receipt, supplier invoice, vehicle and receiver."],
  ["Vendor payment register", "Recorded supplier payments with invoice and payment method."],
  ["Low stock & reorder", "Current products at or below their reorder level."],
  ["Inventory movement register", "Recorded inventory transactions with quantity, unit and value."],
  ["Recent branch transfers", "Latest 100 incoming and outgoing transfers for this branch."],
  ["Gate in / out", "Vehicle entries, exits, approvals and time on premises."],
];
export const purchasingReportNames = purchasingReportCatalog.map(([name]) => name);
const n = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const date = row => String(row.date || row.createdAt || "").slice(0, 10);
const valid = row => !row.deletedAt && !["Cancelled", "Deleted", "Reversed", "Pending", "Draft"].includes(row.status);
const table = (columns, rows, money = [], filter = { label: "Vendor", column: 2 }) => ({ columns, rows, money, filter });

export function buildPurchasingReport(name, { transactions = [], payments = [], orders = [], drafts = [], grns = [], inventory = [], transfers = [] } = {}, matches = () => true) {
  const corrected = new Set(transactions.filter(valid).map(row => row.correctsTransaction).filter(Boolean));
  const ledger = transactions.filter(row => valid(row) && !row.correctionOnly && !corrected.has(row.productionTransaction));
  const inPeriod = row => matches(date(row));
  const payable = buildPurchasePayables(ledger, payments).filter(inPeriod);
  if (name === "Purchase register") return table(
    ["Date", "Purchase no.", "Vendor", "Invoice", "Items", "Total", "Return credit", "Paid", "Balance", "Payment status"],
    payable.map(p => [p.date, p.id, p.supplier, p.invoice, p.itemCount, p.total, p.returnCredit, p.paid, p.balance, p.settlementStatus]), [5, 6, 7, 8]);
  if (name === "Supplier outstanding") {
    const groups = new Map();
    for (const p of payable.filter(p => p.balance > 0.005)) {
      const key = String(p.supplier || "Unknown").trim().toLowerCase();
      const row = groups.get(key) || [p.supplier || "Unknown", 0, 0];
      row[1]++; row[2] += p.balance; groups.set(key, row);
    }
    return table(["Supplier", "Invoices", "Outstanding"], [...groups.values()], [2], { label: "Supplier", column: 0 });
  }
  if (name === "Vendor-wise purchases") {
    const groups = new Map();
    for (const p of payable) {
      const key = String(p.supplier || "Unknown").trim().toLowerCase();
      const row = groups.get(key) || [p.supplier || "Unknown", 0, 0, 0, 0, 0];
      row[1]++; row[2] += p.total; row[3] += p.returnCredit; row[4] += p.paid; row[5] += p.balance; groups.set(key, row);
    }
    return table(["Vendor", "Invoices", "Purchases", "Return credit", "Paid", "Balance"], [...groups.values()], [2, 3, 4, 5], { label: "Vendor", column: 0 });
  }
  const returns = ledger.filter(row => row.type === "Purchase Return" && inPeriod(row));
  if (name === "Purchase return register") {
    const groups = new Map();
    for (const p of returns) {
      const key = p.returnId || p.productionTransaction || p.id;
      const row = groups.get(key) || [date(p), key, p.supplier, p.invoice || p.reference, 0, 0, 0, p.notes || ""];
      row[4]++; row[5] += Math.abs(n(p.tax)); row[6] += Math.abs(n(p.total)); groups.set(key, row);
    }
    return table(["Date", "Return no.", "Vendor", "Original invoice", "Items", "Tax credit", "Total credit", "Reason"], [...groups.values()], [5, 6]);
  }
  if (["Item-wise purchases", "Item-wise purchase returns", "Inventory movement register"].includes(name)) {
    const records = name === "Item-wise purchase returns" ? returns : ledger.filter(row => inPeriod(row) && (name === "Inventory movement register" || row.type === "Purchase"));
    return table(["Date", "Document", "Vendor", "Type", "Item", "SKU", "Quantity", "Unit", "Rate", "Tax", "Total"], records.map(p => [date(p), p.returnId || p.purchaseId || p.reference || p.id, p.supplier || "—", p.type, p.item, p.sku || "", n(p.quantity), unitLabel(p.unit), n(p.unitCost), n(p.tax), n(p.total)]), [8, 9, 10], { label: "Type", column: 3 });
  }
  if (name === "Purchase order register") return table(["Date", "PO number", "Vendor", "Expected delivery", "Items", "Total", "Status"], orders.filter(p => !p.deletedAt && matches(p.orderDate)).map(p => [p.orderDate, p.poNumber, p.vendor, p.expectedDate || "—", p.lines?.length || 0, purchaseOrderTotals(p.lines || []).total, p.status]), [5]);
  if (name === "Pending purchase order items") return table(["Date", "PO number", "Vendor", "Item", "Unit", "Ordered", "Received", "Pending", "Expected delivery"], orders.filter(p => !p.deletedAt && ["Approved", "Partially received"].includes(p.status) && matches(p.orderDate)).flatMap(p => (p.lines || []).filter(l => n(l.quantity) > n(l.receivedQuantity)).map(l => [p.orderDate, p.poNumber, p.vendor, l.name || l.item || l.itemName || l.itemId, unitLabel(l.unit), n(l.quantity), n(l.receivedQuantity), n(l.quantity) - n(l.receivedQuantity), p.expectedDate || "—"])));
  if (name === "Purchase drafts & approvals") return table(["Date", "Draft", "Vendor", "Invoice", "Items", "Status"], drafts.filter(p => !p.deletedAt && ["Draft", "PendingApproval"].includes(p.status) && matches(date(p.entry || p))).map(p => [date(p.entry || p), p.purchaseNumber || p.id, p.entry?.supplier || "—", p.entry?.invoice || "—", p.entry?.lines?.length || 0, p.status === "PendingApproval" ? "Awaiting approval" : p.status]));
  if (name === "Goods receipt register") return table(["Date", "GRN number", "Vendor", "Invoice", "Bill amount", "Vehicle", "Receiver", "Remarks"], grns.filter(p => !p.deletedAt && inPeriod(p)).map(p => [date(p), p.grnNo, p.supplierName, p.invoiceNo, n(p.billAmount), p.vehicleNo || "—", p.receiverName || "—", p.remarks || ""]), [4]);
  if (name === "Vendor payment register") return table(["Date", "Payment", "Vendor", "Invoice", "Method", "Amount", "Reference"], payments.filter(p => valid(p) && inPeriod(p)).map(p => [date(p), p.id, p.vendor, p.invoice || p.purchaseId || "—", p.method || "—", n(p.amount), p.reference || p.note || ""]), [5]);
  if (name === "Low stock & reorder") return table(["Item", "SKU", "Category", "Stock", "Unit", "Reorder level", "Shortfall"], inventory.filter(p => !p.deletedAt && p.status !== "Inactive" && n(p.stock) <= n(p.reorder)).map(p => [p.name, p.sku || "", p.category || "Uncategorised", n(p.stock), unitLabel(p.unit), n(p.reorder), Math.max(0, n(p.reorder) - n(p.stock))]), [], { label: "Category", column: 2 });
  if (name === "Recent branch transfers") return table(["Date", "Reference", "From branch", "To branch", "Item", "Quantity", "Unit"], transfers.filter(p => matches(String(p.posted || "").slice(0, 10))).map(p => [p.posted, p.reference, p.from_branch, p.to_branch, p.item, n(p.quantity), unitLabel(p.unit)]), [], { label: "From branch", column: 2 });
  throw new Error(`Unknown purchasing report: ${name}`);
}
