import { salesBillLines } from "./sales-by-category.js";

// salesBillLines allocates bill discounts and GST to each item in paise.
export function purchaseFacts(rows, profiles, categoryOf) {
  return rows.flatMap(({ bill, id }) => {
    const customer = profiles.get(id);
    if (!customer || bill.training || String(bill.id || "").startsWith("TRAIN-") ||
        ["draft", "hold", "void", "voided", "cancelled", "canceled"].includes(String(bill.status || "").toLowerCase()) ||
        String(bill.paymentStatus || "").toLowerCase() === "terminal pending") return [];
    const items = (bill.items || []).filter(item => Number(item?.qty ?? item?.quantity) > 0);
    return salesBillLines(bill, categoryOf).map((line, index) => {
      const item = items[index];
      const cost = item?.cost;
      const conversion = Number(item?.unitConversion ?? 1);
      const hasCost = cost != null && String(cost).trim() !== "" && Number.isFinite(Number(cost)) &&
        Number(cost) >= 0 && Number.isFinite(conversion) && conversion > 0;
      return { id, name: customer[0], mobile: customer[1], city: String(bill.customerCity || bill.customerLocation || customer.location || "").trim() || "Unspecified",
        category: line.category, bill, sales: line.sales, cost: hasCost ? Math.round(Number(cost) * line.quantity * conversion * 100) : null };
    });
  });
}

export function rankCustomers(facts, { city, category, band, sort }) {
  const groups = new Map();
  for (const fact of facts) {
    if ((city && city !== fact.city) || (category && category !== fact.category)) continue;
    const row = groups.get(fact.id) || { id: fact.id, name: fact.name, mobile: fact.mobile, bills: new Set(), sales: 0, cost: 0, missing: false };
    row.bills.add(fact.bill);
    row.sales += fact.sales;
    row.cost += fact.cost ?? 0;
    row.missing ||= fact.cost == null;
    groups.set(fact.id, row);
  }
  const result = Array.from(groups.values(), row => {
    const profit = row.missing ? null : row.sales - row.cost;
    const margin = profit != null && row.sales > 0 ? 100 * profit / row.sales : null;
    const segment = profit == null ? "Cost unavailable" : profit < 0 ? "Negative profit" :
      margin == null || margin < 10 ? "Low profit" : margin < 25 ? "Medium profit" : "High profit";
    return { ...row, visits: row.bills.size, profit, margin, segment };
  });
  return result.filter(row => !band || row.segment === band).sort((a, b) =>
    (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity) || a.name.localeCompare(b.name));
}
