import { buildBankAccountSummaries } from "./finance-bank-balances.js";
import { inventoryStockAlert } from "./inventory-stock-status.js";
import { isWholesaleRefund, purchaseInvoices } from "./finance-reports.js";

function localDay(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function recordDay(value) {
  if (value instanceof Date) return localDay(value);
  const text = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : text ? localDay(text) : "";
}

function amount(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function totalsForDay(sales, refunds, day) {
  const bills = sales.filter((bill) => recordDay(bill.completedAt || bill.createdAt) === day);
  const returns = refunds.filter((refund) => recordDay(refund.createdAt || refund.date) === day);
  const wholesaleBills = bills.filter((bill) => bill.pricingMode === "Wholesale");
  const wholesaleIds = new Set(sales.filter((bill) => bill.pricingMode === "Wholesale")
    .flatMap((bill) => [bill.id, bill.orderNumber].filter(Boolean)));
  const gross = bills.reduce((sum, bill) => sum + amount(bill.total), 0);
  const returned = returns.reduce((sum, refund) => sum + amount(refund.amount), 0);
  const wholesaleGross = wholesaleBills.reduce((sum, bill) => sum + amount(bill.total), 0);
  const wholesaleReturned = returns
    .filter((refund) => isWholesaleRefund(refund, wholesaleIds))
    .reduce((sum, refund) => sum + amount(refund.amount), 0);
  const cashSales = bills.reduce((sum, bill) => sum + (bill.payment === "Split"
    ? (bill.splitPayments || []).filter((part) => part.method === "Cash").reduce((total, part) => total + amount(part.amount), 0)
    : bill.payment === "Cash" ? amount(bill.total) : 0), 0);
  const cashReturns = returns.filter((refund) => refund.payment === "Cash").reduce((sum, refund) => sum + amount(refund.amount), 0);
  return {
    gross, returned, net: gross - returned, bills: bills.length,
    wholesaleGross, wholesaleReturned, wholesaleNet: wholesaleGross - wholesaleReturned,
    wholesaleBills: wholesaleBills.length, cashSales: cashSales - cashReturns,
  };
}

function fiscalYear(date) {
  const start = date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1;
  return `${start}-${start + 1}`;
}

function periodDates(now) {
  const today = localDay(now);
  const month = today.slice(0, 7);
  const year = fiscalYear(now);
  return {
    today: { from: today, to: today, label: "Today" },
    month: { from: `${month}-01`, to: today, label: "This month" },
    year: { from: `${year.slice(0, 4)}-04-01`, to: today, label: `FY ${year}` },
  };
}

function within(date, period) {
  const day = recordDay(date);
  return Boolean(day && day >= period.from && day <= period.to);
}

function periodActivity(sales, refunds, purchaseTransactions, period) {
  const bills = sales.filter((bill) => within(bill.completedAt || bill.createdAt, period));
  const returns = refunds.filter((refund) => within(refund.createdAt || refund.date, period));
  const invoices = purchaseInvoices(purchaseTransactions.filter((entry) => within(entry.date || entry.createdAt, period)));
  const grossSales = bills.reduce((sum, bill) => sum + amount(bill.total), 0);
  const salesReturns = returns.reduce((sum, refund) => sum + amount(refund.amount), 0);
  const purchaseTotal = invoices.reduce((sum, invoice) => sum + amount(invoice.total), 0);
  const netSales = grossSales - salesReturns;
  return {
    ...period, grossSales, salesReturns, netSales,
    purchaseTotal, purchaseCount: invoices.length,
    purchaseToSalesPercent: netSales > 0 ? purchaseTotal / netSales * 100 : null,
  };
}

export function updateBusinessTargets(current = {}, { monthKey, yearKey, monthlyTarget, annualTarget }) {
  const months = { ...(current?.months || {}) };
  const financialYears = { ...(current?.financialYears || {}) };
  if (Number(monthlyTarget) > 0) months[monthKey] = Number(monthlyTarget);
  else delete months[monthKey];
  if (Number(annualTarget) > 0) financialYears[yearKey] = Number(annualTarget);
  else delete financialYears[yearKey];
  return { ...current, months, financialYears };
}

export function buildBusinessPulse({ sales = [], refunds = [], inventory = [], inventoryTransactions = [], banks = [], receipts = [], expenses = [], vendorPayments = [], journals = [], targets = {}, now = new Date() } = {}) {
  const today = new Date(now);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const day = localDay(today);
  const current = totalsForDay(sales, refunds, day);
  const previous = totalsForDay(sales, refunds, localDay(yesterday));
  const trend = previous.net ? ((current.net - previous.net) / Math.abs(previous.net)) * 100 : null;
  const stock = inventory.reduce((result, item) => {
    const alert = inventoryStockAlert(item, inventory);
    if (alert === "Out of stock") result.out += 1;
    if (alert === "Low stock") result.low += 1;
    return result;
  }, { out: 0, low: 0 });
  const activeBanks = banks.filter((bank) => bank.status !== "Inactive");
  const bankBalances = activeBanks.length ? buildBankAccountSummaries({
    banks: activeBanks, receipts, expenses, vendorPayments,
    journals: journals.map((entry) => ({ ...entry, lines: Array.isArray(entry.lines) && entry.lines.length ? entry.lines : [
      { account: entry.debitAccount, debit: entry.amount }, { account: entry.creditAccount, credit: entry.amount },
    ] })),
    salesLedger: sales, refundLedger: refunds,
  }) : [];
  const pettyLines = journals.filter((entry) => entry.status === "Posted")
    .flatMap((entry) => Array.isArray(entry.lines) && entry.lines.length ? entry.lines : [
      { account: entry.debitAccount, debit: entry.amount }, { account: entry.creditAccount, credit: entry.amount },
    ])
    .filter((line) => /petty cash/i.test(String(line.account || "")));
  const pettyCashMovement = pettyLines.length
    ? pettyLines.reduce((sum, line) => sum + amount(line.debit) - amount(line.credit), 0)
    : null;
  const week = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (6 - index));
    return { day: localDay(date), label: date.toLocaleDateString("en-IN", { weekday: "short" }), ...totalsForDay(sales, refunds, localDay(date)) };
  });
  const periods = periodDates(today);
  const activity = Object.fromEntries(Object.entries(periods).map(([key, period]) => [
    key, periodActivity(sales, refunds, inventoryTransactions, period),
  ]));
  const monthKey = day.slice(0, 7);
  const yearKey = fiscalYear(today);
  const monthlyTarget = amount(targets?.months?.[monthKey]);
  const annualTarget = amount(targets?.financialYears?.[yearKey]);
  return {
    day, current, previous, trend, stock, stockAlerts: stock.out + stock.low,
    bankBalance: bankBalances.length ? bankBalances.reduce((sum, bank) => sum + amount(bank.currentBalance), 0) : null,
    bankCount: bankBalances.length, pettyCashMovement, week, activity,
    targets: { monthKey, yearKey, monthlyTarget, annualTarget,
      monthlyProgress: monthlyTarget > 0 ? activity.month.netSales / monthlyTarget * 100 : null,
      annualProgress: annualTarget > 0 ? activity.year.netSales / annualTarget * 100 : null },
  };
}
