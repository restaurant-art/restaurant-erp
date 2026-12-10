export const creditFilterFields = [["name", "Customer"], ["location", "Location"], ["balanceStatus", "Credit due"], ["walletStatus", "Wallet balance"], ["pointsStatus", "Loyalty points"]];
export const creditSortGroups = [["Customer", [["name:asc", "Name (A–Z)"], ["name:desc", "Name (Z–A)"], ["location:asc", "Location (A–Z)"]]], ["Balances", [["balance:desc", "Credit due (highest first)"], ["balance:asc", "Credit due (lowest first)"], ["walletBalance:desc", "Wallet balance (highest first)"], ["creditSales:desc", "Credit sales (highest first)"], ["settled:desc", "Settled (highest first)"], ["points:desc", "Points (highest first)"]]]];
export function creditFilterValue(customer, field) {
  if (field === "balanceStatus") return customer.balance > 0 ? "Credit due" : "No credit due";
  if (field === "walletStatus") return customer.walletBalance > 0 ? "Wallet funds available" : "No wallet funds";
  if (field === "pointsStatus") return customer.points > 0 ? "Points available" : "No points";
  return String(customer[field] || "Not provided");
}
export function filterCreditCustomers(customers, filters, sort) {
  const [field, direction] = (sort === "default" ? "balance:desc" : sort).split(":");
  return customers.filter(customer => Object.entries(filters).every(([key, value]) => !value || creditFilterValue(customer, key) === value)).sort((a, b) => {
    const difference = ["name", "location"].includes(field) ? String(a[field] || "").localeCompare(String(b[field] || "")) : Number(a[field] || 0) - Number(b[field] || 0);
    return difference * (direction === "desc" ? -1 : 1) || a.name.localeCompare(b.name);
  });
}
