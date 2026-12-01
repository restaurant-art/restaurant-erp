import React, { useState } from "react";
import { setupKitchen } from "./production-api.js";

export function KitchenStart({ data, storeId, reload, onOpenKitchen }) {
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
      <div className="kp-card-head"><h3>{label ? `Kitchen for ${label}` : "Kitchen Operations"}</h3><p>Use the branch already selected in UVPRO for recipes, production, and stock.</p></div>
      {data.canSetupFromDirectory && <button type="button" disabled={busy} onClick={() => connect("directory")}>{busy ? "Opening kitchen…" : "Open this branch’s kitchen"}</button>}
      {!data.canSetupFromDirectory && <p role="status">Ask a Super Admin to open Kitchen Operations for this branch.</p>}
      {error && <p className="kp-error" role="alert">{error}</p>}
    </section>
  </section>;
}
