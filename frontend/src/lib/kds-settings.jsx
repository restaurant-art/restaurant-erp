import React, { useState } from "react";
import { ArrowLeft, ChefHat } from "lucide-react";
import { useBusinessState } from "./use-business-state.js";
import { saveKdsSettings } from "./cloud.js";
import { isKdsEnabled } from "./kds-settings.js";
import "./kds-settings.css";

export function KdsSettings({ activeStore, canManage, onBack }) {
  const storeId = String(activeStore?.id || "");
  const [saved] = useBusinessState(`vestora-kds-settings-${storeId}`, { enabled: true });
  const [requested, setRequested] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const enabled = requested ?? isKdsEnabled(saved);

  async function toggle() {
    if (!canManage || !storeId || saving) return;
    const next = !enabled;
    setRequested(next);
    setSaving(true);
    setError("");
    try {
      await saveKdsSettings(storeId, next);
    } catch (cause) {
      setError(`KDS setting was not saved. ${cause.message || "Please try again."}`);
    } finally {
      setRequested(null);
      setSaving(false);
    }
  }

  return (
    <section className="screen settings-detail-screen kds-settings-screen" aria-label="Kitchen display settings">
      <button type="button" className="settings-back-button" onClick={onBack}><ArrowLeft size={16} /> Back to settings</button>
      <header className="kds-settings-heading">
        <span className="kds-settings-icon"><ChefHat size={27} /></span>
        <div><span className="kds-settings-eyebrow">KITCHEN OPERATIONS</span><h2>Kitchen display</h2><p>Control the KDS screen for {activeStore?.name || "this store"} / {activeStore?.branch || "this branch"}.</p></div>
      </header>
      <div className="kds-settings-panel">
        <div className="kds-settings-panel-copy">
          <h3>Enable KDS</h3>
          <p>Show restaurant POS and table orders on the kitchen display. Turning this off pauses the screen. Tickets remain saved and appear again when you turn it on.</p>
        </div>
        <label className="kds-settings-switch">
          <input type="checkbox" checked={enabled} disabled={!canManage || !storeId || saving} onChange={toggle} aria-label="Enable KDS" />
          <span className="kds-settings-switch-track" aria-hidden="true" />
          <strong>{enabled ? "On" : "Off"}</strong>
        </label>
      </div>
      <p className="kds-settings-feedback" role="status">{saving ? "Saving to server…" : error || (enabled ? "KDS is enabled for this branch. Changes save automatically." : "KDS is paused for this branch. Changes save automatically.")}</p>
    </section>
  );
}
