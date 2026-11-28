import React, { useEffect, useState } from "react";
import { prepareRawBtReceipt } from "./rawbt-receipt.js";

export function isAndroidPrintingDevice(userAgent = globalThis.navigator?.userAgent || "") {
  return /Android/i.test(userAgent);
}

export function RawBtPrintDialog({ request, onClose, onSystemPrint, notify }) {
  const [result, setResult] = useState({ preparing: true, intent: "", error: "", sent: false });

  useEffect(() => {
    let active = true;
    setResult({ preparing: true, intent: "", error: "", sent: false });
    prepareRawBtReceipt(request).then(
      (intent) => { if (active) setResult({ preparing: false, intent, error: "", sent: false }); },
      (error) => { if (active) setResult({ preparing: false, intent: "", error: error?.message || "Could not prepare this bill", sent: false }); },
    );
    return () => { active = false; };
  }, [request]);

  return (
    <div className="shift-modal-backdrop rawbt-print-backdrop" role="presentation">
      <section className="shift-modal rawbt-print-modal" role="dialog" aria-modal="true" aria-labelledby="rawbt-print-title">
        <div className="shift-modal-head">
          <div><p>Android printing</p><h2 id="rawbt-print-title">{request.autoCut !== false ? "Print and cut bill" : "Print bill"}</h2></div>
          <button type="button" onClick={onClose}>Close</button>
        </div>
        <div className="rawbt-print-content" aria-live="polite">
          {result.preparing ? <p>Preparing the receipt…</p> : result.error ? <p role="alert">{result.error}</p> : result.sent ? <p>Sent to RawBT. Check the printer before printing this bill again.</p> : <>
            {request.paymentRecorded && <p>Payment recorded. Tap below to print your receipt.</p>}
            <p>Print on the default printer you configured in RawBT.</p>
            <p>{request.paper === "58mm" ? "58mm" : "80mm"} paper · {request.copies || 1} {request.copies === 1 ? "copy" : "copies"} · {request.autoCut !== false ? "Partial cut after each bill" : "Automatic cut off"}</p>
          </>}
        </div>
        <div className="shift-actions">
          {!result.sent && <button type="button" onClick={onSystemPrint}>Use system print</button>}
          {result.intent && !result.sent && <a className="primary-table-action rawbt-send-button" href={result.intent} onClick={() => {
            setResult((current) => ({ ...current, sent: true }));
            notify("Sent to RawBT; check the printer");
          }}>Send bill to RawBT</a>}
          {result.sent && <button type="button" onClick={onClose}>Done</button>}
        </div>
      </section>
    </div>
  );
}
