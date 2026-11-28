import React, { useEffect, useId, useRef, useState } from "react";
import { CreditCard, Printer, ReceiptText, X } from "lucide-react";
import { billingPrintOptions } from "./billing-printer.js";
import { isAndroidPrintingDevice, RawBtPrintDialog } from "./rawbt-print-dialog.jsx";
import { buildTableBillPreview } from "./table-bill-preview.js";
import "./table-bill-dialog.css";

const money = (value) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(value);
const printClass = "printing-table-bill";
const receiptSelector = ".table-bill-print-receipt";

export function TableBillDialog({ table, orders, billTemplate, billingPrinter, renderReceipt, renderCheckout, printReceipt, notify, onClose }) {
  const titleId = useId();
  const selectId = useId();
  const [selectedId, setSelectedId] = useState(() => orders[0]?.id || "");
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState("");
  const [receiptSent, setReceiptSent] = useState(false);
  const [rawBtRequest, setRawBtRequest] = useState(null);
  const [checkoutOrder, setCheckoutOrder] = useState(null);
  const [settledBill, setSettledBill] = useState(null);
  const busyRef = useRef(false);
  const closeRef = useRef(null);
  const timerRef = useRef(null);
  const autoPrintIds = useRef(new Set());
  const completedIds = useRef(new Set());
  const activeOrder = orders.find((order) => String(order.id) === String(selectedId)) || orders[0];
  const bill = settledBill || buildTableBillPreview(activeOrder);
  const options = billingPrintOptions(billingPrinter);
  const template = { ...billTemplate, printerSize: options?.paper || billTemplate.printerSize,
    billTitle: settledBill ? billTemplate.billTitle : "TABLE BILL · PAYMENT PENDING", showOrderInfo: true, showPayment: true };

  function finishPrinting() {
    document.body.classList.remove(printClass);
    busyRef.current = false;
    setPrinting(false);
  }

  useEffect(() => {
    const previousFocus = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    window.addEventListener("afterprint", finishPrinting);
    return () => {
      window.removeEventListener("afterprint", finishPrinting);
      window.clearTimeout(timerRef.current);
      document.body.classList.remove(printClass);
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!checkoutOrder && !rawBtRequest && !printing) closeRef.current?.focus({ preventScroll: true });
  }, [checkoutOrder, rawBtRequest, printing]);

  useEffect(() => {
    if (!settledBill?.id) return;
    // Run only after the paid receipt has replaced the pending preview in the
    // DOM. Claim before dispatch, including failed/uncertain jobs: only an
    // explicit reprint may send those again, never an effect or checkout retry.
    const key = `uvpro-table-receipt-attempt:${settledBill.storeId || ""}:${settledBill.id}`;
    if (autoPrintIds.current.has(key)) return;
    autoPrintIds.current.add(key);
    try {
      if (window.sessionStorage.getItem(key)) return;
      window.sessionStorage.setItem(key, "attempted");
    } catch { /* The in-memory guard still works when browser storage is unavailable. */ }
    void printBill();
  }, [settledBill]);

  function systemPrint() {
    setRawBtRequest(null);
    busyRef.current = true;
    setPrinting(true);
    setPrintError("");
    document.body.classList.add(printClass);
    timerRef.current = window.setTimeout(() => {
      try { window.print(); }
      catch (error) { finishPrinting(); setPrintError(error?.message || "Could not open the print dialog."); }
    }, 80);
  }

  async function printBill() {
    if (busyRef.current || !bill?.items.length) return;
    busyRef.current = true;
    setPrinting(true);
    setPrintError("");
    if (isAndroidPrintingDevice() || options?.transport === "rawbt") {
      setRawBtRequest({ ...options, selector: receiptSelector, paper: template.printerSize,
        copies: options?.copies || 1, autoCut: billingPrinter?.autoCut !== false, paymentRecorded: Boolean(settledBill) });
      return;
    }
    if (!options) { systemPrint(); return; }
    try {
      await printReceipt({ ...options, selector: receiptSelector, autoCut: billingPrinter?.autoCut !== false });
      setReceiptSent(true);
      notify(`Bill ${bill.orderNumber} sent to ${options.printerName}`);
    } catch (error) {
      setPrintError(`${error?.message || "Could not print this bill."} Check the printer before trying again.`);
    } finally { finishPrinting(); }
  }

  function showPaidBill(paidBill) {
    if (!paidBill?.id || completedIds.current.has(paidBill.id)) return;
    completedIds.current.add(paidBill.id);
    setSettledBill(paidBill);
    setCheckoutOrder(null);
    setPrintError("");
    setReceiptSent(false);
  }

  function handleKeyDown(event) {
    if (rawBtRequest || checkoutOrder) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      if (!busyRef.current) onClose();
    }
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled), select:not(:disabled), [tabindex="0"]')];
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  return <>
    <div className="shift-modal-backdrop table-bill-backdrop" role="presentation" inert={rawBtRequest || checkoutOrder ? true : undefined} aria-hidden={rawBtRequest || checkoutOrder ? true : undefined}>
      <section className="table-bill-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={handleKeyDown}>
        <header className="table-bill-header">
          <span className="table-bill-symbol" aria-hidden="true"><ReceiptText size={24} /></span>
          <div><p>{table.floor} floor</p><h2 id={titleId}>{table.name} bill</h2></div>
          <button ref={closeRef} type="button" className="table-bill-close" onClick={onClose} disabled={printing} aria-label="Close table bill"><X size={20} /></button>
        </header>
        {bill ? <>
          <div className="table-bill-order-bar">
            {!settledBill && orders.length > 1 ? <label htmlFor={selectId}>Choose bill · {orders.length} open
              <select id={selectId} value={activeOrder.id} disabled={printing} onChange={(event) => { setSelectedId(event.target.value); setPrintError(""); }}>
                {orders.map((order) => <option key={order.id} value={order.id}>{order.orderNumber || order.id} · {money(buildTableBillPreview(order)?.total || 0)}</option>)}
              </select>
            </label> : <div><span>Bill / order number</span><strong>{bill.orderNumber}</strong></div>}
            <span className={settledBill ? "table-bill-paid" : "table-bill-pending"}>{settledBill ? `Paid · ${settledBill.payment}` : "Payment pending"}</span>
            {settledBill && orders.some((order) => order.id !== settledBill.tableOrderId) && <button type="button" className="table-bill-other" disabled={printing} onClick={() => { setSettledBill(null); setSelectedId(orders.find((order) => order.id !== settledBill.tableOrderId)?.id || ""); setPrintError(""); setReceiptSent(false); }}>Other open bills</button>}
          </div>
          <div className="table-bill-preview" tabIndex={0} aria-label="Bill preview">{renderReceipt(bill, template)}</div>
          {printError && <div className="table-bill-print-error" role="alert"><p>{printError}</p><button type="button" onClick={systemPrint} disabled={printing}>Use system print</button></div>}
          <footer className="table-bill-footer">
            <div><span>{bill.itemCount} {bill.itemCount === 1 ? "item" : "items"} · {settledBill ? "Paid" : "Total"}</span><strong>{money(bill.total)}</strong><small>{settledBill ? printError ? "Payment recorded · Printing needs attention" : printing ? "Payment recorded · Printing receipt…" : receiptSent ? "Payment recorded · Receipt sent" : "Payment recorded · Receipt ready" : "Final adjustments at checkout"}</small></div>
            <div className="table-bill-actions">
              <button type="button" className={`table-bill-print-button${!settledBill ? " is-secondary" : ""}`} onClick={printBill} disabled={printing || !bill.items.length}><Printer size={18} />{printing ? "Printing…" : printError ? "Retry print" : settledBill ? "Reprint bill" : "Print bill"}</button>
              {!settledBill && <button type="button" className="table-bill-settle-button" disabled={printing || !bill.items.length || !renderCheckout} title={!renderCheckout ? "POS access is required to settle bills" : undefined} onClick={() => setCheckoutOrder(normalizeCheckoutOrder(activeOrder))}><CreditCard size={18} />Settle bill</button>}
            </div>
          </footer>
        </> : <div className="table-bill-empty"><ReceiptText size={38} aria-hidden="true" /><h3>No open bill</h3><p>Orders saved for {table.name} will appear here.</p><button type="button" onClick={onClose}>Back to tables</button></div>}
      </section>
    </div>
    {rawBtRequest && <RawBtPrintDialog request={rawBtRequest} notify={notify} onClose={() => { setRawBtRequest(null); finishPrinting(); }} onSystemPrint={systemPrint} />}
    {checkoutOrder && renderCheckout?.({ order: checkoutOrder, onClose: () => setCheckoutOrder(null), onComplete: showPaidBill })}
  </>;
}

function normalizeCheckoutOrder(order) {
  // Keep the reviewed version stable while checkout is open. The checkout
  // revalidates it against current orders before accepting payment.
  return { ...order, items: (order.items || []).map((item) => ({ ...item })) };
}
