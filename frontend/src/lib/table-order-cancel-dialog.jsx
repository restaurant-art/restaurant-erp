import React, { useEffect, useId, useRef } from "react";
import { ReceiptText, Trash2, X } from "lucide-react";
import "./table-order-cancel-dialog.css";

const suggestedReasons = ["Customer request", "Duplicate order", "Item unavailable"];

export function TableOrderCancelDialog({ request, tableName, orderNumber, subtotal, itemCount, quantity, onQuantityChange, reason, onReasonChange, physicallyUsed, onPhysicallyUsedChange, busy, onClose, onConfirm, formatMoney }) {
  const titleId = useId();
  const reasonId = useId();
  const reasonHelpId = useId();
  const reasonRef = useRef(null);
  const fullBill = request.type === "order";
  const selectedQuantity = Number(quantity);
  const validQuantity = fullBill || Number.isInteger(selectedQuantity) && selectedQuantity >= 1 && selectedQuantity <= Number(request.item.qty);
  const amount = fullBill ? subtotal : (validQuantity ? selectedQuantity : 0) * Number(request.item.price || 0);

  useEffect(() => {
    const previousFocus = document.activeElement;
    reasonRef.current?.focus({ preventScroll: true });
    return () => { if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true }); };
  }, []);

  function handleKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onClose();
    }
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)')];
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  return (
    <div className="shift-modal-backdrop order-cancel-backdrop" role="presentation">
      <form className="shift-modal order-cancel-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy || undefined} onSubmit={onConfirm} onKeyDown={handleKeyDown}>
        <header className="order-cancel-header">
          <span className="order-cancel-icon" aria-hidden="true"><ReceiptText size={23} /></span>
          <div className="order-cancel-heading">
            <span className="order-cancel-eyebrow">{tableName ? `Table ${tableName}` : "Table order"}</span>
            <h2 id={titleId}>{fullBill ? "Cancel full bill" : "Cancel item"}</h2>
          </div>
          <button className="order-cancel-close" type="button" aria-label="Close cancellation dialog" disabled={busy} onClick={onClose}><X size={19} /></button>
        </header>

        <div className="order-cancel-body">
          <div className="order-cancel-summary">
            <div className="order-cancel-reference">
              <span>{fullBill ? "Bill number" : "Item to cancel"}</span>
              <strong>{fullBill ? orderNumber : request.item.name}</strong>
              <small>{fullBill ? `${itemCount} ${itemCount === 1 ? "item" : "items"} in this bill` : `Bill ${orderNumber}`}</small>
              {!fullBill && request.item.notes && <small>{request.item.notes}</small>}
            </div>
            <div className="order-cancel-amount"><span>Cancellation amount</span><strong>{formatMoney(amount)}</strong></div>
          </div>

          {!fullBill && <label className="order-cancel-quantity">
            <span><strong>Quantity to cancel</strong><small>{request.item.qty} ordered · {formatMoney(request.item.price)} each</small></span>
            <input type="number" min="1" max={request.item.qty} step="1" value={quantity} onChange={(event) => onQuantityChange(event.target.value)} disabled={busy} required />
          </label>}

          <div className="order-cancel-field">
            <label htmlFor={reasonId}>Cancellation reason <span>Required</span></label>
            <div className="order-cancel-suggestions" aria-label="Suggested cancellation reasons">
              {suggestedReasons.map((suggestion) => <button key={suggestion} type="button" aria-pressed={reason === suggestion} disabled={busy} onClick={() => { onReasonChange(suggestion); reasonRef.current?.focus(); }}>{suggestion}</button>)}
            </div>
            <textarea id={reasonId} ref={reasonRef} value={reason} onChange={(event) => onReasonChange(event.target.value)} placeholder="Tell us why this is being cancelled…" aria-describedby={reasonHelpId} minLength={5} maxLength={180} rows={3} disabled={busy} required />
            <div className="order-cancel-field-help"><span id={reasonHelpId}>At least 5 characters</span><span>{reason.length}/180</span></div>
          </div>

          <label className={`order-cancel-waste${physicallyUsed ? " is-checked" : ""}`}>
            <input type="checkbox" checked={physicallyUsed} onChange={(event) => onPhysicallyUsedChange(event.target.checked)} disabled={busy} />
            <span><strong>Food already prepared or used</strong><small>Record the prepared quantity as waste.</small></span>
          </label>
        </div>

        <footer className="order-cancel-actions">
          <button className="order-cancel-keep" type="button" disabled={busy} onClick={onClose}>Keep order</button>
          <button className="order-cancel-confirm" type="submit" disabled={busy || reason.trim().length < 5 || !validQuantity}><Trash2 size={16} aria-hidden="true" />{busy ? "Cancelling…" : fullBill ? "Cancel full bill" : "Cancel item"}</button>
        </footer>
      </form>
    </div>
  );
}
