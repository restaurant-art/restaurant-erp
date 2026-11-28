import { inventoryProductStock, inventoryReorderLevel } from "./inventory-stock-status.js";
import { customerCreditAmount } from "./customer-ledger.js";

const dateFormatter = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const timeFormatter = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
function dateLabel(value, withTime = false) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? (withTime ? timeFormatter : dateFormatter).format(date) : null;
}

// Format only the selected report. Its records are the same array counted on the card.
export function operationalReportTable(report, inventory = []) {
  function table(columns, cells, { money = [], totals = [], period = "All dates" } = {}) {
    return { columns, rows: report.records.map(cells), money, totals, period };
  }
  switch (report.id) {
    case "today-sales":
      return table(["Bill", "Transaction", "Date and time", "Payment", "Net sales"],
        (entry) => [entry.billId, entry.type, dateLabel(entry.date, true), entry.payment, entry.amount],
        { money: [4], totals: [4], period: "Today" });
    case "live-kitchen":
      return table(["Kitchen ticket", "Order", "Table or service", "Items", "Status", "Sent at"],
        (ticket) => [ticket.id, ticket.orderNumber, ticket.table, ticket.items?.join(" · "), ticket.status, dateLabel(ticket.createdAt, true)],
        { period: "Active tickets" });
    case "low-stock":
    case "negative-stock":
      return table(["Product", "SKU", "Stock", "Unit", "Reorder level"],
        (item) => [item.name, item.sku, inventoryProductStock(item, inventory), item.unit, inventoryReorderLevel(item, inventory)], { period: "Current stock" });
    case "expired-stock":
      return table(["Product", "SKU", "Batch", "Expiry date", "Stock", "Unit"],
        (item) => [item.name, item.sku, item.batchNumber || item.batchLabel, dateLabel(item.expiryDate || item.expiry), item.stock, item.unit], { period: "Current stock" });
    case "missing-ean":
    case "discontinued":
      return table(["Product", "SKU", "Category", "Unit", "Status"],
        (item) => [item.name, item.sku, item.category, item.unit, item.status || "Active"], { period: "Current products" });
    case "below-minimum":
    case "purchase-above-selling":
    case "scheme-below-purchase":
    case "zero-purchase-price":
      return table(["Product", "SKU", "Purchase price", "Selling price", "Minimum selling price", "Scheme price"],
        (item) => [item.name, item.sku, item.cost, item.sellingPrice, item.minimumSellingPrice, item.schemePrice],
        { money: [2, 3, 4, 5], period: "Current prices" });
    case "closing-review":
      return table(["Shift", "Cashier", "Closed at", "Expected cash", "Counted cash", "Variance"],
        (shift) => [shift.id, shift.cashierName, dateLabel(shift.closedAt, true), shift.expectedClosingCash, shift.closingBalance, shift.variance],
        { money: [3, 4, 5], totals: [3, 4, 5], period: "Pending reconciliation" });
    case "bill-approval":
    case "po-progress":
    case "po-awaiting":
    case "purchase-requests":
    case "po-drafts":
      return table(["Reference", "Document", "Vendor", "Date", "Item lines", "Status"], (entry) => {
        const document = entry.entry || entry;
        return [document.invoice || document.poNumber || entry.id, entry.documentType || "Purchase order", document.supplier || document.vendor,
          dateLabel(document.orderDate || document.date || entry.createdAt), (document.lines || document.items)?.length,
          entry.status === "PendingApproval" ? "Pending approval" : entry.status];
      });
    case "service-approval":
    case "service-dues":
      return table(["Invoice", "Supplier", "Description", "Date", "Amount", "Status"],
        (entry) => [entry.invoice || entry.reference || entry.id, entry.supplier || entry.vendor, entry.description || entry.type,
          dateLabel(entry.date || entry.createdAt), entry.total ?? entry.amount, entry.paymentStatus || entry.status], { money: [4], totals: [4] });
    case "voucher-mapping":
    case "awaiting-return":
    case "transfer-awaiting":
    case "transfer-drafts":
      return table(["Reference", "Transaction", "Item", "Quantity", "Date", "Status"],
        (entry) => [entry.invoice || entry.reference || entry.id, entry.type, entry.item || entry.name, entry.qty || entry.quantity, dateLabel(entry.date || entry.createdAt), entry.status]);
    case "grn":
      return table(["Receipt", "Invoice", "Vendor", "Received", "Item lines", "Total"],
        (receipt) => [receipt.grnNo || receipt.id, receipt.invoiceNo, receipt.supplierName, dateLabel(receipt.date || receipt.createdAt), receipt.items?.length, receipt.billAmount],
        { money: [5], totals: [5] });
    case "bill-dues":
      return table(["Invoice", "Vendor", "Date", "Invoice total", "Return credit", "Paid", "Outstanding"],
        (purchase) => [purchase.invoice || purchase.id, purchase.supplier, dateLabel(purchase.date || purchase.createdAt), purchase.total, purchase.returnCredit, purchase.paid, purchase.balance],
        { money: [3, 4, 5, 6], totals: [6], period: "Outstanding invoices" });
    case "delivery-credit":
      return table(["Bill", "Order", "Customer", "Date and time", "Payment", "Credit amount"],
        (bill) => [bill.id, bill.orderNumber, bill.customerName || "Walk-in", dateLabel(bill.completedAt || bill.createdAt, true), bill.payment, customerCreditAmount(bill)],
        { money: [5], totals: [5] });
    case "paper-receipts":
      return table(["Receipt", "Customer", "Date", "Purpose", "Amount", "Status"],
        (entry) => [entry.reference || entry.id, entry.customer, dateLabel(entry.date || entry.createdAt), entry.purpose, entry.amount, entry.status],
        { money: [4], totals: [4] });
    default:
      throw new Error("No operational detail report registered for " + report.id);
  }
}
