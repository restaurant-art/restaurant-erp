const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function showVoidApprovalDialog(state) {
  return Boolean(state && state.phase !== "checking" && !(state.phase === "applying" && !state.challengeId));
}

// The server binds approval to the exact bill quantities, independent of prices,
// presentation order, or the cancellation audit timestamp.
export function billVoidTarget(before, after) {
  const key = (item) => {
    if (item.lineId != null && String(item.lineId)) return String(item.lineId);
    const identifier = [item.id, item.menuItemId, item.sku].find((value) => value != null && String(value));
    return identifier === undefined ? String(item.name || "") : `${identifier}::${String(item.name || "").trim().toLowerCase()}`;
  };
  const lines = (items = []) => items.map((item) => ({
    key: key(item),
    qty: String(item.qty ?? item.quantity ?? 0),
  }));
  return { billId: String(before.id || before.orderNumber || ""), before: lines(before.items),
    after: lines(after?.items), cancelBill: !after || ["cancelled", "canceled", "void", "voided"].includes(String(after.status || "").toLowerCase()) };
}

export function createVoidApproval({ storeId, request, onChange, onError = () => {}, onBypass = () => {}, training = false }) {
  let active = null;
  let disposed = false;
  const publish = () => onChange(active ? {
    phase: active.phase, summary: active.summary, error: active.error || "",
    challengeId: active.challengeId || "", maskedPhone: active.maskedPhone || "",
  } : null);
  const present = (operation) => !disposed && active === operation;
  const post = (path, body) => request(`action-otp/${path}`, {
    method: "POST", body: JSON.stringify({ storeId: String(storeId), action: "pos_item_delete", ...body }),
  });

  async function apply(operation, approvalToken) {
    if (!present(operation)) return false;
    operation.phase = "applying";
    publish();
    try {
      await operation.continue(approvalToken);
      return true;
    } catch (error) {
      if (present(operation)) onError(error.message || "The bill could not be updated. Reopen it and try again.");
      return false;
    } finally {
      if (present(operation)) { active = null; publish(); }
    }
  }

  async function send(operation) {
    // Keep the first policy check out of the OTP dialog. When the server has
    // OTP turned off, opening and immediately closing that dialog is misleading.
    if (operation.phase !== "checking") operation.phase = "requesting";
    operation.error = "";
    operation.challengeId = "";
    publish();
    try {
      if (!operation.prepared && operation.prepare) {
        await operation.prepare();
        operation.prepared = true;
      }
      // Always ask the server, even if this browser cached an older Off setting.
      const result = await post("request", { target: operation.target });
      if (!present(operation)) return false;
      if (result?.otpRequired === false) {
        const applied = await apply(operation);
        if (applied) onBypass();
        return applied;
      }
      if (!uuid.test(result?.challengeId || "")) throw new Error("Approval could not be started. Please try again.");
      Object.assign(operation, { phase: "waiting", challengeId: result.challengeId, maskedPhone: result.maskedPhone });
      publish();
    } catch (error) {
      if (present(operation)) {
        operation.phase = "error";
        const detail = error.message || "Could not request WhatsApp approval.";
        operation.error = /bill has not been changed/i.test(detail) ? detail : `${detail} The bill has not been changed.`;
        publish();
      }
    }
    return false;
  }

  return {
    async run(continuation, summary = "Remove an item from this bill", target, { prepare } = {}) {
      if (disposed) return false;
      if (active) { onError("Finish or cancel the pending OTP approval first."); return false; }
      // Only the isolated training POS bypasses a live approval request.
      if (training) { await continuation(); return true; }
      // Snapshot before starting the asynchronous request; callers may keep
      // editing their draft object while the approver receives the code.
      active = { continue: continuation, prepare, prepared: false, summary, target: target ? JSON.parse(JSON.stringify(target)) : undefined, phase: "checking" };
      return send(active);
    },
    async verify(code) {
      const operation = active;
      if (!operation || operation.phase !== "waiting" || !/^\d{6}$/.test(code)) return false;
      operation.phase = "verifying";
      operation.error = "";
      publish();
      try {
        const result = await post("verify", { challengeId: operation.challengeId, code, target: operation.target });
        if (!present(operation)) return false;
        if (!uuid.test(result?.approvalToken || "")) throw new Error("The server did not approve this action. Request a new code.");
        return apply(operation, result.approvalToken);
      } catch (error) {
        if (present(operation)) {
          operation.phase = "waiting";
          operation.error = error.message || "The code could not be verified.";
          publish();
        }
        return false;
      }
    },
    resend() {
      return active && ["waiting", "error"].includes(active.phase) ? send(active) : Promise.resolve(false);
    },
    cancel() {
      if (active && ["verifying", "applying"].includes(active.phase)) return;
      active = null;
      publish();
    },
    dispose() { disposed = true; active = null; },
  };
}
