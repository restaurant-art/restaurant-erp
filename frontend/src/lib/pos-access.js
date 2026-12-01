export function normalizeStaffStatus(status) {
  return String(status || "Active").trim().toLowerCase();
}

export function normalizeStaffRole(role) {
  return String(role || "").trim().replaceAll("_", " ").toLowerCase();
}

function roleCanOperatePos(role, storeId) {
  const isActive = normalizeStaffStatus(role?.status) === "active";
  const isForStore = role?.storeId === "GLOBAL" || String(role?.storeId || "") === String(storeId || "");
  const modules = Array.isArray(role?.modules) ? role.modules : [];
  return isActive && isForStore && modules.some((module) => String(module).trim().toLowerCase() === "pos");
}

export function isEligiblePosCashier(user, customRoles, storeId) {
  const userStoreId = String(user?.storeId || "GLOBAL");
  const isForStore = String(storeId || "GLOBAL") === "GLOBAL" || userStoreId === "GLOBAL" || userStoreId === String(storeId);
  if (!isForStore || normalizeStaffStatus(user?.status) !== "active") return false;

  const role = normalizeStaffRole(user?.role);
  if (role === "cashier") return true;
  return (Array.isArray(customRoles) ? customRoles : []).some((customRole) => (
    normalizeStaffRole(customRole?.name) === role && roleCanOperatePos(customRole, storeId)
  ));
}

export function isCashierAssignedToPos(user, posType) {
  const assignment = String(user?.posAssignment || "").trim().toLowerCase();
  return !assignment || assignment === posType;
}

export const POS_SHIFT_OVERTIME_MS = 24 * 60 * 60 * 1000;

export function isPosShiftOvertime(shift, now = Date.now()) {
  if (!shift || shift.closedAt) return false;
  const openedAt = Date.parse(shift.openedAt || "");
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  return Number.isFinite(openedAt) && Number.isFinite(nowMs) && nowMs - openedAt >= POS_SHIFT_OVERTIME_MS;
}

export function findOpenStoreShift(shifts) {
  return (Array.isArray(shifts) ? shifts : [])
    .filter((shift) => shift && !shift.closedAt)
    .sort((first, second) => (Date.parse(second.openedAt) || 0) - (Date.parse(first.openedAt) || 0))[0] || null;
}

export function shiftPosType(shift, cashiers = []) {
  const recorded = String(shift?.posType || "").trim().toLowerCase();
  if (recorded === "restaurant" || recorded === "erp") return recorded;
  const owner = (Array.isArray(cashiers) ? cashiers : []).find((cashier) => String(cashier.id) === String(shift?.cashierId));
  // Older shifts did not store a POS type. Infer it from the cashier's
  // assignment; shifts from before POS assignments default to Restaurant POS.
  return String(owner?.posAssignment || "").trim().toLowerCase() === "erp" ? "erp" : "restaurant";
}

export function canCashierUseOpenShift(cashier, openShift) {
  return Boolean(cashier) && (!openShift || String(openShift.cashierId) === String(cashier.id));
}

export function restorePosCashierSession(savedCashier, eligibleCashiers) {
  if (!savedCashier?.id || !Array.isArray(eligibleCashiers)) return null;
  return eligibleCashiers.find((cashier) => String(cashier.id) === String(savedCashier.id)) || null;
}
