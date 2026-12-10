// Only the mounted, permission-checked report screen can supply its figures.
// No report expressions, SQL or model-generated code are executed here.
let pending = null;
const listeners = new Set();
export const reportRequest = () => pending;
export function subscribeReportRequest(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function cancelReportRequest() {
  if (!pending) return;
  clearTimeout(pending.timeout); clearTimeout(pending.settle);
  const previous = pending; pending = null;
  previous.reject(new Error("Report request cancelled."));
}
export function requestReportFigures(report, open) {
  cancelReportRequest();
  return new Promise((resolve, reject) => {
    const request = { ...report, resolve, reject, sections: new Map() };
    pending = request;
    request.timeout = setTimeout(() => {
      if (pending === request) { pending = null; reject(new Error("The report did not finish loading. Open the report to check its filters or connection.")); }
    }, 20000);
    for (const listener of listeners) listener();
    open(report);
  });
}
export function publishReportFigures(snapshot) {
  const request = pending;
  if (!request || request.name !== snapshot.name) return;
  request.sections.set(snapshot.section || snapshot.name, snapshot);
  clearTimeout(request.settle);
  request.settle = setTimeout(() => {
    if (pending !== request) return;
    clearTimeout(request.timeout); pending = null;
    request.resolve({ ...snapshot, sections: [...request.sections.values()] });
  }, 700);
}
