import { inventoryProductStock, inventoryStockStatus } from './inventory-stock-status.js';
import { closedCounterShifts, openCounterShifts } from './counter-shift-reports.js';

import { buildPurchasePayables } from "./vendor-settlements.js";
import { customerCreditAmount } from "./customer-ledger.js";

const list = (value) => Array.isArray(value) ? value : [];
const lower = (value) => String(value || "").trim().toLowerCase();
const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const isStatus = (record, statuses) => statuses.includes(lower(record?.status));
const priorityByTone = { critical: 3, warning: 2, neutral: 1 };

export function sortOperationalReportsByPriority(reports = []) {
  return list(reports)
    .map((report, index) => ({ report, index }))
    .sort((first, second) => {
      const firstCount = number(first.report?.count);
      const secondCount = number(second.report?.count);
      const firstHasActivity = firstCount > 0;
      const secondHasActivity = secondCount > 0;
      if (firstHasActivity !== secondHasActivity) return firstHasActivity ? -1 : 1;

      const firstPriority = Number.isFinite(Number(first.report?.priority))
        ? Number(first.report.priority)
        : priorityByTone[lower(first.report?.tone)] || 1;
      const secondPriority = Number.isFinite(Number(second.report?.priority))
        ? Number(second.report.priority)
        : priorityByTone[lower(second.report?.tone)] || 1;
      if (firstPriority !== secondPriority) return secondPriority - firstPriority;
      if (firstHasActivity && firstCount !== secondCount) return secondCount - firstCount;
      return first.index - second.index;
    })
    .map(({ report }) => report);
}

export function isCompletedOperationalSale(bill) {
  return Boolean(bill) && !bill.training && !isStatus(bill, ["draft", "held", "cancelled", "canceled", "void", "voided", "deleted", "reversed"]);
}

function postedPurchases(transactions, payments) {
  // Older receipts identified an invoice by vendor and invoice number.
  const entries = transactions.map((entry) => {
    if (lower(entry.type) !== "purchase" || entry.purchaseId) return entry;
    const invoice = entry.invoice || entry.reference;
    const purchaseId = entry.sourceDraftId || (invoice && [lower(entry.supplier), lower(invoice)].join(" / ")) || entry.id;
    return { ...entry, type: "Purchase", purchaseId, invoice, total: entry.total ?? entry.cost };
  });
  return buildPurchasePayables(entries, payments);
}

export function buildDashboardOperationalReports({
  inventory = [], purchaseOrders = [], purchaseDrafts = [], inventoryTransactions = [],
  vendorPayments = [], financeReceipts = [], supplierDocuments = [], shifts = [], sales = [],
  now = new Date(), storeId = "", refunds = [], kitchenTickets = [], goodsReceipts = [], lastShiftClose,
} = {}) {
  const inBranch = (records) => list(records).filter((record) => record && (!storeId || !record.storeId || String(record.storeId) === String(storeId)));
  const items = inBranch(inventory);
  const masterItems = items.filter((item) => !item.parentProductId && !item.productEanMrpBatch);
  const activeItems = masterItems.filter((item) => !isStatus(item, ["inactive", "discontinued"]));
  const orders = inBranch(purchaseOrders);
  const drafts = inBranch(purchaseDrafts);
  const transactions = inBranch(inventoryTransactions);
  const documents = inBranch(supplierDocuments);
  const receipts = inBranch(financeReceipts);
  const completedSales = inBranch(sales).filter(isCompletedOperationalSale);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const isToday = (value) => value && new Date(value).toDateString() === today.toDateString();
  const todaysBills = completedSales.filter((bill) => isToday(bill.completedAt || bill.createdAt));
  const todaysRefunds = inBranch(refunds).filter((refund) => isToday(refund.createdAt || refund.date) && isCompletedOperationalSale(refund));
  const dailyMovements = [
    ...todaysBills.map((bill) => ({ billId: bill.id, type: "Sale", date: bill.completedAt || bill.createdAt, payment: bill.payment, amount: number(bill.total) })),
    ...todaysRefunds.map((refund) => ({ billId: refund.billId, type: "Refund", date: refund.createdAt || refund.date, payment: refund.payment, amount: -number(refund.amount) })),
  ];
  const liveTickets = inBranch(kitchenTickets).filter((ticket) => isStatus(ticket, ["new", "preparing", "ready"]));
  const pendingBillApprovals = [
    ...drafts.filter((entry) => isStatus(entry, ["pendingapproval", "pending approval", "submitted for approval"])).map((entry) => ({ ...entry, documentType: "Purchase bill" })),
    ...orders.filter((entry) => isStatus(entry, ["submitted for approval", "sent"])).map((entry) => ({ ...entry, documentType: "Purchase order" })),
  ];
  const purchases = postedPurchases(transactions, inBranch(vendorPayments));
  const serviceBills = documents.filter((entry) => /service/.test(lower(entry.type || entry.category || entry.kind)));
  const purchaseTransactions = transactions.filter((entry) => lower(entry.type) === "purchase");
  const returnTransactions = transactions.filter((entry) => lower(entry.type) === "purchase return");
  const transferTransactions = transactions.filter((entry) => /transfer/.test(lower(entry.type)));
  const expiredStock = items.filter((item) => {
    const expiry = item.expiryDate || item.expiry;
    if (!expiry || number(item.stock) <= 0) return false;
    const expiryDate = new Date(`${String(expiry).slice(0, 10)}T23:59:59`);
    return Number.isFinite(expiryDate.getTime()) && expiryDate < today;
  });
  const cards = [
    ["today-sales", "Today's sales", dailyMovements, `${todaysBills.length} completed ${todaysBills.length === 1 ? "bill" : "bills"} today · Sales after refunds`, "reports", "Daily sales", "neutral", "sales"],
    ["live-kitchen", "Live kitchen", liveTickets, `${liveTickets.filter((ticket) => isStatus(ticket, ["ready"])).length} ready · Active kitchen tickets`, "kds", "", "warning", "kitchen"],
    ["low-stock", "Low stock", items.filter((item) => !item.parentProductId && inventoryStockStatus(item, items) === "Low stock"), "Products at or below their reorder level", "inventory", "low-stock", "critical", "stock"],
    ["bill-approval", "Bill approval", pendingBillApprovals, "Purchase bills waiting for approval", "inventory", "purchase", "warning", "approval"],
    ["service-approval", "Service bill approval", serviceBills.filter((entry) => isStatus(entry, ["pending", "pending approval", "submitted"])), "Service bills waiting for approval", "finance", "Expenses", "warning", "approval"],
    ["open-counters", "Open counter shifts", openCounterShifts(shifts, storeId), "Counters currently open", "reports", "Open counter shifts", "critical", "counter"],
    ["closing-review", "Counter closing report", closedCounterShifts(shifts, storeId, lastShiftClose).filter((entry) => !entry.reconciledAt && !isStatus(entry, ["reconciled"])), "Closings pending reconciliation", "reports", "Cashier closing", "critical", "counter"],
    ["missing-ean", "Items pending EAN", activeItems.filter((item) => !String(item.barcode || item.ean || item.eanCode || "").trim() && !list(item.eanMrpOptions).some((option) => String(option.barcode || "").trim())), "Products without an EAN barcode", "inventory", "create", "warning", "inventory"],
    ["below-minimum", "Items below minimum price", activeItems.filter((item) => item.minimumSellingPrice != null && number(item.sellingPrice) < number(item.minimumSellingPrice)), "Selling price below the saved minimum", "inventory", "create", "warning", "pricing"],
    ["purchase-above-selling", "Purchase price above selling price", activeItems.filter((item) => number(item.cost) > 0 && number(item.sellingPrice) < number(item.cost)), "Products currently selling below cost", "inventory", "create", "critical", "pricing"],
    ["scheme-below-purchase", "Scheme price below purchase price", activeItems.filter((item) => item.schemePrice != null && item.schemePrice !== "" && number(item.schemePrice) < number(item.cost)), "Scheme prices below recorded cost", "inventory", "create", "warning", "pricing"],
    ["voucher-mapping", "Voucher items pending mapping", purchaseTransactions.filter((entry) => !entry.itemId), "Purchase lines not linked to Product Master", "inventory", "purchase", "warning", "mapping"],
    ["zero-purchase-price", "Items with zero purchase price", activeItems.filter((item) => number(item.cost) <= 0), "Products without a purchase price", "inventory", "create", "warning", "pricing"],
    ["awaiting-return", "Items awaiting return", returnTransactions.filter((entry) => isStatus(entry, ["pending", "awaiting return", "draft"])), "Supplier returns still pending", "inventory", "purchase-return", "neutral", "return"],
    ["bill-dues", "Vendor bill dues", purchases.filter((purchase) => purchase.balance > 0.005), "Purchase invoices with an unpaid balance", "finance", "Vendor Payments", "neutral", "dues"],
    ["service-dues", "Service bill dues", serviceBills.filter((entry) => !isStatus(entry, ["paid", "cancelled", "reversed"])), "Service invoices due for payment", "finance", "Expenses", "neutral", "dues"],
    ["grn", "Goods receipt notes", inBranch(goodsReceipts).filter((entry) => !entry.deletedAt), "Goods receipt notes in the branch register", "inventory", "grn", "neutral", "receipt"],
    ["expired-stock", "Items with expired stock", expiredStock, "Expired batches that still have stock", "inventory", "variants", "critical", "expiry"],
    ["negative-stock", "Items with negative stock", masterItems.filter((item) => inventoryProductStock(item, items) < 0), "Products with stock below zero", "inventory", "negative-stock", "critical", "inventory"],
    ["sales-receipts", "Sales receipts", completedSales, "Completed POS sales receipts · All dates", "reports", "Daily sales", "neutral", "receipt"],
    ["delivery-credit", "Delivery credit sales receipts", completedSales.filter((bill) => lower(bill.orderType) === "delivery" && (lower(bill.payment) === "credit" || customerCreditAmount(bill) > 0)), "Delivery bills paid wholly or partly on credit", "reports", "Daily sales", "neutral", "receipt"],
    ["paper-receipts", "Paper receipts", receipts.filter((entry) => entry.paperReceipt || /paper/.test(lower(entry.receiptType))), "Receipts recorded from paper documents", "finance", "Receipts", "neutral", "receipt"],
    ["po-progress", "Purchase orders in progress", orders.filter((entry) => isStatus(entry, ["submitted for approval", "sent", "approved", "partially received"])), "Orders moving through approval or receipt", "inventory", "purchase-order", "neutral", "purchase"],
    ["po-awaiting", "Purchase orders awaiting goods", orders.filter((entry) => isStatus(entry, ["approved", "partially received"])), "Approved orders not fully received", "inventory", "purchase-order", "warning", "purchase"],
    ["purchase-requests", "Purchase requests", orders.filter((entry) => isStatus(entry, ["requested", "purchase request"])), "Requests waiting to become orders", "inventory", "purchase-order", "neutral", "purchase"],
    ["transfer-awaiting", "Transfer notes awaiting receipt", transferTransactions.filter((entry) => isStatus(entry, ["sent", "in transit", "awaiting receipt"])), "Stock transfers awaiting material receipt", "inventory", "stock", "neutral", "transfer"],
    ["discontinued", "Discontinued items", masterItems.filter((item) => isStatus(item, ["inactive", "discontinued"])), "Products removed from active sale", "inventory", "create", "neutral", "inventory"],
    ["transfer-drafts", "Draft transfer notes", transferTransactions.filter((entry) => isStatus(entry, ["draft"])), "Transfer notes still in draft", "inventory", "stock", "neutral", "transfer"],
    ["po-drafts", "Draft purchase orders", orders.filter((entry) => isStatus(entry, ["draft"])), "Purchase orders not yet submitted", "inventory", "purchase-order", "neutral", "purchase"],
  ];
  return cards.map(([id, title, records, description, module, view, tone, icon]) => {
    const report = { id, title, records, count: records.length, description, module, view, tone, icon };
    if (id === "sales-receipts" || id === "open-counters") report.registerRange = "All";
    if (["today-sales", "live-kitchen", "low-stock"].includes(id)) report.category = "overview";
    if (id === "today-sales") {
      report.count = records.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0) / 100;
      report.displayValue = report.count.toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2, minimumFractionDigits: 0 });
    }
    return report;
  });
}
