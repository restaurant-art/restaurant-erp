import React, { useEffect, useState } from "react";
import { loadProductChanges } from "./production-api.js";

function fieldLabel(key) {
  const labels = { sku: "SKU", mrp: "MRP", plu: "PLU", gstRate: "GST rate", stock: "Available stock", cost: "Unit cost" };
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ");
  return labels[key] || words.charAt(0).toUpperCase() + words.slice(1);
}

function displayValue(value) {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

export function ProductChangeHistory({ storeId, productId, onOpen, formatDate }) {
  const latest = Boolean(onOpen);
  const [cursors, setCursors] = useState([null]);
  const [page, setPage] = useState(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const before = cursors.at(-1);
  useEffect(() => {
    let active = true;
    setPage(null);
    setError(false);
    loadProductChanges(storeId, productId, before, latest).then(result => {
      if (active) setPage(result);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [storeId, productId, before, latest, retry]);

  return <section className="product-detail-section">
    <div className="product-detail-section-title"><h4>{latest ? "Last changed by" : "Change history"}</h4></div>
    {error ? <p role="alert">Could not load change history. <button type="button" onClick={() => setRetry(n => n + 1)}>Retry</button></p> :
      !page ? <p role="status">Loading change history…</p> : !page.rows.length ? <p>No recorded changes for this product.</p> :
      page.rows.map(row => <article key={row.id} className="product-change-event">
        <strong>{row.actor_name}</strong>
        <small>User ID {row.actor_id}</small>
        <p>{row.action} · {formatDate(row.occurred_at)}</p>
        {row.reason && <p>{row.reason}</p>}
        {row.changes && Object.keys(row.changes).length > 0 && <details>
          <summary>View changed fields ({Object.keys(row.changes).length})</summary>
          <div className="product-record-scroll"><table className="product-record-table">
            <thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead>
            <tbody>{Object.entries(row.changes).map(([field, [oldValue, newValue]]) => <tr key={field}>
              <th scope="row">{fieldLabel(field)}</th><td>{displayValue(oldValue)}</td><td>{displayValue(newValue)}</td>
            </tr>)}</tbody></table></div>
        </details>}
      </article>)}
    {latest && page?.rows.length > 0 && <button type="button" onClick={onOpen}>View change history</button>}
    {!latest && <div className="inventory-page-controls">
      {cursors.length > 1 && <button type="button" onClick={() => setCursors(values => values.slice(0,-1))}>Newer changes</button>}
      {page?.next && <button type="button" onClick={() => setCursors(values => [...values, page.next])}>Older changes</button>}
    </div>}
  </section>;
}
