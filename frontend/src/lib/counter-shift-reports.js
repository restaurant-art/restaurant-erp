// Expired shifts stay visible here until their cash is reconciled.
export function openCounterShifts(shifts = [], storeId = "") {
  return (Array.isArray(shifts) ? shifts : [])
    .filter((shift) => shift && !shift.closedAt
      && (!storeId || !shift.storeId || String(shift.storeId) === String(storeId)))
    .sort((first, second) => (Date.parse(second.openedAt) || 0) - (Date.parse(first.openedAt) || 0));
}

export function closedCounterShifts(shifts = [], storeId = "", lastClose) {
  const branchShifts = (Array.isArray(shifts) ? shifts : []).filter((shift) => shift && (!storeId || !shift.storeId || String(shift.storeId) === String(storeId)));
  const closed = branchShifts.filter((shift) => shift.closedAt);
  if (lastClose?.closedAt && (!storeId || !lastClose.storeId || String(lastClose.storeId) === String(storeId))
      && !branchShifts.some((shift) => lastClose.id && shift.id ? shift.id === lastClose.id : shift.closedAt === lastClose.closedAt)) {
    closed.push(lastClose);
  }
  return closed.sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));
}
