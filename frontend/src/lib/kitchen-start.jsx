import React, { useState } from "react";
import { setupKitchen } from "./production-api.js";

export function KitchenStart({ data, storeId, reload, onOpenKitchen }) {
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const connect = async (selection) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await setupKitchen(storeId, selection); await reload(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const kitchens = data.availableKitchens || [];
  const branches = data.branches || [];
  const label = [data.store?.name, data.store?.branch].filter(Boolean).join(" / ");
  return <section className="screen kitchen-workspace" aria-busy={busy}>
    <header className="kp-heading"><div><span className="kp-eyebrow">KITCHEN OPERATIONS</span><h2>Recipes, production & output</h2><p>Set up recipes and serving portions, record production, and review stock and reports.</p></div></header>
    {onOpenKitchen && kitchens.length > 0 && <section className="kp-card">
      <div className="kp-card-head"><h3>Open a saved kitchen</h3><p>Continue with its saved recipes, production batches, stock and reports.</p></div>
      <div className="kp-saved-kitchens">{kitchens.map((kitchen) => <div className="kp-saved-kitchen" key={kitchen.storeId}>
        <div><strong>{kitchen.name}</strong><span>{kitchen.branch}</span></div>
        <button type="button" onClick={() => onOpenKitchen(kitchen.storeId)}>Open Kitchen Operations</button>
      </div>)}</div>
    </section>}
    <section className="kp-card">
      <div className="kp-card-head"><h3>{label ? `Kitchen for ${label}` : "Connect this branch’s kitchen"}</h3><p>This branch needs its own kitchen connection before recipes and production can be saved.</p></div>
      {data.canSetupFromDirectory && <button type="button" disabled={busy} onClick={() => connect("directory")}>{busy ? "Opening kitchen…" : "Open this branch’s kitchen"}</button>}
      {branches.length > 0 && <details open={!data.canSetupFromDirectory}><summary>Link an existing branch</summary>
        <form className="kp-form" onSubmit={(event) => { event.preventDefault(); connect(branch); }}>
          <label className="kp-field"><span>Branch</span><select value={branch} onChange={(event) => setBranch(event.target.value)} required disabled={busy}>
            <option value="">Select a branch…</option>{branches.map((row) => <option key={row.id} value={row.id}>{row.restaurant__name} / {row.name}</option>)}
          </select></label>
          <button type="submit" disabled={busy || !branch}>Open kitchen workspace</button>
        </form>
      </details>}
      {!data.canSetupFromDirectory && !branches.length && <p role="status">Ask a Super Admin to connect this store’s branch to Kitchen Operations.</p>}
      {error && <p className="kp-error" role="alert">{error}</p>}
    </section>
  </section>;
}
