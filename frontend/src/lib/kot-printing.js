const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

export function kotPrintTitle(order, isTest = false) {
  if (isTest) return "QZ TRAY TEST PRINT";
  if (order?.kotIsCancellation) {
    const title = order.kotCancellationType === "order" ? "FULL BILL CANCELLATION KOT" : "CANCELLATION KOT";
    return order.kotIsReprint ? `REPRINT · ${title}` : title;
  }
  return order?.kotIsAddon ? `ADD-ON ${Math.max(1, Number(order.kotBatchNumber || 2) - 1)} · KITCHEN ORDER TICKET` : "KITCHEN ORDER TICKET";
}

export function buildKotPrintHtml({ printerName, paper, order, isTest = false, printedAt = new Date().toLocaleString("en-IN") }) {
  const cancellation = !isTest && order?.kotIsCancellation;
  const ticketId = isTest ? "TEST-KOT" : cancellation ? order.orderNumber || order.id : order?.kotId || order?.orderNumber || "KOT";
  const lines = isTest ? [{ qty: 1, name: "Printer test" }, { qty: 1, name: "KOT connection" }] : order?.kotPrintItems || order?.items || [];
  const itemsHtml = lines.map((item) => `<p><b>${cancellation ? "CANCEL " : ""}${escapeHtml(item.qty || 1)} ×</b> ${escapeHtml(item.name)}${item.notes ? `<br><small>Note: ${escapeHtml(item.notes)}</small>` : ""}</p>`).join("");
  const width = paper === "58mm" ? "52mm" : "72mm";
  const cancellationHtml = cancellation ? `<section class="cancellation"><strong>STOP PREPARATION</strong><p>Cancel only the quantities listed below.</p><p>Reason: ${escapeHtml(order.kotCancellationReason)}</p>${order.kotCancelledBy ? `<p>Cancelled by: ${escapeHtml(order.kotCancelledBy)}</p>` : ""}${order.kotCancelledAt ? `<p>Cancelled at: ${escapeHtml(new Date(order.kotCancelledAt).toLocaleString("en-IN"))}</p>` : ""}</section>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>@page{margin:0}*{box-sizing:border-box}body{font-family:Arial,sans-serif;width:${width};margin:0;padding:3mm;color:#000;font-size:12pt}header{text-align:center;border-bottom:1px dashed #000;padding-bottom:2mm;margin-bottom:2mm}h2{font-size:14pt;margin:0 0 2mm}header strong{font-size:12pt;overflow-wrap:anywhere}.meta{font-size:10pt;margin:1mm 0 3mm}.items p{margin:2mm 0;word-break:break-word}.cancellation{border:2px solid #000;padding:2mm;font-size:10pt;overflow-wrap:anywhere}.cancellation>strong{display:block;text-align:center;font-size:13pt}.cancellation p{margin:1mm 0}footer{border-top:1px dashed #000;margin-top:3mm;padding-top:2mm;text-align:center;font-size:9pt}</style></head><body><header><h2>${kotPrintTitle(order, isTest)}</h2><strong>${escapeHtml(ticketId)}</strong></header><div class="meta">${isTest ? "UVPRO KOT printer test" : `Bill / Order: ${escapeHtml(order?.orderNumber || "—")}<br>Table: ${escapeHtml(order?.tableName || "—")}<br>Waiter: ${escapeHtml(order?.waiterName || "—")}<br>Printed: ${escapeHtml(printedAt)}${order?.customerNote ? `<br>Order note: ${escapeHtml(order.customerNote)}` : ""}`}</div>${cancellationHtml}<main class="items">${itemsHtml}</main><footer>UVPRO · ${escapeHtml(printerName)}</footer></body></html>`;
}
