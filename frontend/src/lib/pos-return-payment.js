const cents = (value) => Math.max(0, Math.round(Number(value || 0) * 100));

export const refundPayoutMethods = ["Cash", "UPI", "Card", "Bank Transfer", "Wallet", "Credit", "Original Payment Method", "Split Payment"];

export function returnPaymentSources(bill) {
  if (!bill) return [];
  const sources = bill.payment === "Split"
    ? (bill.splitPayments || []).map(({ method, amount }) => ({ method, amount: cents(amount) }))
    : [{ method: bill.payment, amount: cents(bill.payment === "Credit" ? bill.creditAmount ?? bill.total : bill.payment === "Wallet" ? bill.walletRedemption ?? bill.total : bill.paidAmount ?? bill.total) }];
  if (bill.payment !== "Wallet" && cents(bill.walletRedemption) > 0) sources.push({ method: "Wallet", amount: cents(bill.walletRedemption) });
  return [...new Set(sources.map((entry) => entry.method))].filter(Boolean).map((method) => ({
    method,
    amount: sources.filter((entry) => entry.method === method).reduce((sum, entry) => sum + entry.amount, 0) / 100,
  })).filter((entry) => entry.amount > 0);
}

export function remainingReturnSources(bill, ledger = []) {
  const ids = new Set([bill?.id, bill?.orderNumber].filter(Boolean).map(String));
  const used = new Map();
  for (const entry of ledger) {
    if (![entry.billId, entry.orderNumber].some((id) => id && ids.has(String(id)))) continue;
    const allocations = Array.isArray(entry.sourceAllocations) && entry.sourceAllocations.length
      ? entry.sourceAllocations
      : [{ method: entry.originalPayment || entry.payment, amount: entry.amount }];
    for (const allocation of allocations) used.set(allocation.method, (used.get(allocation.method) || 0) + cents(allocation.amount));
  }
  return returnPaymentSources(bill).map((source) => ({
    method: source.method,
    amount: Math.max(0, cents(source.amount) - (used.get(source.method) || 0)) / 100,
  }));
}

export function allocateReturnSources(bill, ledger, amount, destination) {
  const value = Number(amount);
  if (!bill || !Number.isFinite(value) || value <= 0 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) return { error: "Enter a valid return amount" };
  let outstanding = cents(value);
  const eligible = remainingReturnSources(bill, ledger).filter((source) => destination === "Credit"
    ? source.method === "Credit"
    : ["Original Payment Method", "Split Payment"].includes(destination) || source.method !== "Credit");
  const sourceAllocations = [];
  for (const source of eligible) {
    const used = Math.min(outstanding, cents(source.amount));
    if (used > 0) sourceAllocations.push({ method: source.method, amount: used / 100 });
    outstanding -= used;
  }
  if (outstanding > 0) return { error: destination === "Credit" ? "Refund exceeds the remaining credit balance" : "Return exceeds the bill's remaining paid amount" };
  return { sourceAllocations };
}
