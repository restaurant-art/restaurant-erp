import { gateStatus } from "./gate-pass.js";
import { unitLabel } from "./unit-display.js";

export const gateReportBasis = { either: "Gate in or out date", entry: "Gate in date", exit: "Gate out date" };
export const gateReportStatuses = { all: "All statuses", inside: "Still inside (all)", pending: "Awaiting approval", approved: "Exit approved", exited: "Exited" };
export function gateReportTime(value, zone = "Asia/Kolkata") {
  return value ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", hour12: false, timeZone: zone }).format(new Date(value)) : "—";
}
export function gateReportDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds))) return "—";
  const minutes = Math.max(0, Math.floor(Number(seconds) / 60));
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return [days ? `${days}d` : "", hours ? `${hours}h` : "", `${minutes % 60}m`].filter(Boolean).join(" ");
}
export const GATE_REPORT_COLUMNS = ["Vehicle number", "Vehicle type", "Driver name", "Driver phone", "Supplier / company", "Status",
  "Gate in number", "Gate in time", "Entry purpose", "Entry material", "Entry quantity", "Entry unit", "Entry remarks", "Recorded by", "Bill references",
  "Gate out number", "Gate out time", "Exit purpose", "Bill / challan", "Destination", "Exit material", "Exit quantity", "Exit unit", "Waste type", "Amount",
  "Exit requested by", "Exit approved by", "Exit approved at", "Exit recorded by", "Exit remarks", "Time on premises"];
const numeric = (value) => value === null || value === undefined || value === "" ? "" : Number(value);
export function gateReportRows(records, zone) {
  return records.map((record) => {
    const out = record.exit || {};
    return [record.vehicle_number, record.vehicle_type, record.driver_name, record.driver_phone, record.supplier_name, gateStatus(record),
      record.gate_in_number, gateReportTime(record.entered_at, zone), record.purpose, record.material, numeric(record.quantity), unitLabel(record.unit), record.remarks, record.entered_by,
      (record.bills || []).map((bill) => bill.number).join("; "), out.gate_out_number, gateReportTime(out.exited_at, zone), out.purpose, out.document_number, out.destination,
      out.material, numeric(out.quantity), unitLabel(out.unit), out.waste_type, numeric(out.amount), out.requested_by_name, out.approved_by_name,
      gateReportTime(out.approved_at, zone), out.exited_by_name, out.remarks, gateReportDuration(record.duration_seconds)];
  });
}
