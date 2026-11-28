export function posDraftBillId(orderNumber, orderCreatedAt) {
  const createdAt = orderCreatedAt instanceof Date ? orderCreatedAt.toISOString() : new Date(orderCreatedAt).toISOString();
  return `draft:${orderNumber}:${createdAt}`;
}

const identity = (draft) => draft ? posDraftBillId(draft.orderNumber, draft.orderCreatedAt) : "";

export function holdPosDraft(state, owner, draft) {
  const bucket = state?.[owner] || {};
  return { ...state, [owner]: { ...bucket, active: null,
    held: [{ ...draft, status: "held" }, ...(bucket.held || []).filter((entry) => identity(entry) !== identity(draft))] } };
}

export function resumePosDraft(state, owner, draft, currentDraft) {
  const bucket = state?.[owner] || {};
  const held = (bucket.held || []).filter((entry) => identity(entry) !== identity(draft) && identity(entry) !== identity(currentDraft));
  return { ...state, [owner]: { ...bucket, active: { ...draft, status: "active" },
    held: currentDraft && identity(currentDraft) !== identity(draft) ? [{ ...currentDraft, status: "held" }, ...held] : held } };
}
