import React, { useEffect, useReducer } from "react";
import { publishReportFigures, reportRequest, subscribeReportRequest } from "./vesty-report-bridge.js";

const cellText = value => value == null ? "—" : Array.isArray(value) ? value.map(cellText).join(" ")
  : React.isValidElement(value) ? cellText(value.props.children) : String(value);

export function useVestyReportSnapshot({ name, section, columns = [], rows = [], totals = {}, totalRows = rows.length, period = "", loading = false, error = "", applyRequest }) {
  const [, refresh] = useReducer(value => value + 1, 0);
  useEffect(() => subscribeReportRequest(refresh), []);
  useEffect(() => {
    const request = reportRequest();
    if (!request || request.name !== name || loading || error) return;
    if (applyRequest?.(request)) return;
    publishReportFigures({ name, section, columns: columns.map(cellText), rows: rows.slice(0, 30).map(row => row.map(cellText)),
      exportRows: rows.map(row => row.map(cellText)),
      totalRows, totals: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, cellText(value)])),
      period, asOf: new Date().toISOString() });
  });
}
