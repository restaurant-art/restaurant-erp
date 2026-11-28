const restaurantOrderTypes = new Set(["dine-in", "takeaway", "delivery", "online"]);
const normalized = (value) => String(value ?? "").trim().toLowerCase();

function isRestaurantSale(bill) {
  if (!bill || bill.training) return false;
  const channel = normalized(bill.salesChannel);
  // Bills saved before the two POS screens had a channel still have their service type.
  return channel ? channel === "restaurant pos" : restaurantOrderTypes.has(normalized(bill.orderType));
}

export function restaurantKitchenTickets(tickets, branchBills) {
  const billsById = new Map(branchBills.map((bill) => [bill.id, bill]));
  return tickets.filter((ticket) => {
    if (ticket.training || (ticket.salesChannel && normalized(ticket.salesChannel) !== "restaurant pos")) return false;
    if (ticket.tableOrderId) return true;
    const bill = billsById.get(ticket.billId) || billsById.get(ticket.stockOrderRef)
      || billsById.get(String(ticket.id).replace(/^KOT-/, "BILL-"));
    if (bill) return isRestaurantSale(bill);
    return isRestaurantSale({ salesChannel: ticket.salesChannel, orderType: ticket.orderType || ticket.table });
  });
}

export function createKdsOrderFromBill(bill) {
  if (!isRestaurantSale(bill)) return null;
  return {
    id: bill.id.replace("BILL", "KOT"),
    billId: bill.id,
    orderNumber: bill.orderNumber,
    salesChannel: "Restaurant POS",
    storeId: bill.storeId,
    table: bill.tableName || bill.orderType,
    age: "Just now",
    status: "New",
    items: bill.items.map((item) => `${item.qty} ${item.name}${item.notes ? ` - ${item.notes}` : ""}`),
    createdAt: bill.createdAt || new Date().toISOString(),
    stockOrderRef: bill.stockOrderRef || "",
    stockItems: bill.items,
  };
}
