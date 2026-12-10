export const vehicleTypes = ["Truck", "Lorry", "Pickup", "Van", "Car", "Other"];
export const entryPurposes = ["Supplier Goods Delivery", "Purchase Delivery", "Stock Transfer", "Sales Delivery Vehicle", "Waste Collection", "Scrap Collection", "Supplier Return", "Company Vehicle", "Maintenance", "Other"];
export const exitPurposes = ["Empty Vehicle", "Goods Dispatch", "Stock Transfer", "Supplier Return", "Waste Disposal", "Scrap Sale", "Damaged Goods Return", "Company Vehicle", "Maintenance", "Other"];
export const restrictedExits = new Set(["Goods Dispatch", "Stock Transfer", "Supplier Return", "Waste Disposal", "Scrap Sale", "Damaged Goods Return"]);
export const wasteExits = new Set(["Waste Disposal", "Scrap Sale", "Damaged Goods Return"]);
export const gateStatus = (record) => record.status === "EXITED" ? "Exited" : record.exit?.approved_at ? "Exit approved" : record.status === "PENDING_APPROVAL" ? "Awaiting approval" : "Inside";
export const normalizeVehicleNumber = (value) => String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export function filterGateVisits(visits, query = "", filter = "All") {
  const term = query.trim().toLowerCase();
  const vehicleTerm = normalizeVehicleNumber(query);
  return visits.filter((record) => {
    if (filter === "Inside" && record.status === "EXITED") return false;
    if (filter === "Exited" && record.status !== "EXITED") return false;
    if (filter === "Awaiting approval" && (record.status !== "PENDING_APPROVAL" || record.exit?.approved_at)) return false;
    return !term || [record.gate_in_number, record.vehicle_number, record.driver_name, record.driver_phone,
      record.supplier_name, record.purpose, ...(record.bills || []).map((bill) => bill.number)]
      .some((value) => String(value || "").toLowerCase().includes(term))
      || Boolean(vehicleTerm && normalizeVehicleNumber(record.vehicle_number).includes(vehicleTerm));
  }).sort((a, b) => (Date.parse(b.entered_at) || 0) - (Date.parse(a.entered_at) || 0));
}
const clean = (value) => String(value ?? "").trim();
function decimal(value, label, places = 3) {
  if (clean(value) === "") return null;
  if (!new RegExp(`^\\d+(?:\\.\\d{1,${places}})?$`).test(clean(value)) || !Number.isFinite(Number(value))) throw new Error(`${label} must be zero or greater with up to ${places} decimal places.`);
  return clean(value);
}
export function gateEntryPayload(draft, storeId) {
  const vehicle_number = normalizeVehicleNumber(draft.vehicle_number);
  if (!vehicle_number || vehicle_number.length > 40) throw new Error("Enter a valid vehicle number.");
  if (!clean(draft.driver_name)) throw new Error("Enter the driver's name.");
  if (!vehicleTypes.includes(draft.vehicle_type) || !entryPurposes.includes(draft.purpose)) throw new Error("Choose a vehicle type and entry purpose.");
  return { store_id: storeId, vehicle_number, vehicle_type: draft.vehicle_type, driver_name: clean(draft.driver_name),
    driver_phone: clean(draft.driver_phone), supplier_name: clean(draft.supplier_name), purpose: draft.purpose,
    material: clean(draft.material), quantity: decimal(draft.quantity, "Quantity"), unit: clean(draft.unit), remarks: clean(draft.remarks),
    bills: (draft.bills || []).filter((bill) => clean(bill.number)).map((bill) => ({ number: clean(bill.number),
      bill_date: bill.bill_date || null, amount: clean(bill.amount) === "" ? null : decimal(bill.amount, "Bill amount", 2) })) };
}
export function gateExitPayload(draft, storeId) {
  if (!exitPurposes.includes(draft.purpose)) throw new Error("Choose an exit purpose.");
  const result = { store_id: storeId, purpose: draft.purpose };
  for (const key of ["material", "document_number", "unit", "destination", "waste_type", "remarks"]) result[key] = clean(draft[key]);
  result.quantity = decimal(draft.quantity, "Quantity");
  result.amount = decimal(draft.amount, "Amount", 2);
  if (["Goods Dispatch", "Stock Transfer", "Supplier Return"].includes(result.purpose) && !result.document_number) throw new Error("Enter the bill or challan reference.");
  if (wasteExits.has(result.purpose) && (!result.material || !result.unit || !result.destination || !result.waste_type || !(Number(result.quantity) > 0))) throw new Error("Enter the material, quantity, unit, destination and waste type.");
  if (result.purpose === "Scrap Sale" && result.amount === null) throw new Error("Enter the scrap sale amount.");
  return result;
}
