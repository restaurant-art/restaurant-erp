import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, LockKeyhole, MessageCircle, ShieldCheck } from "lucide-react";
import { useBusinessState } from "./use-business-state.js";
import { cloudApiRequest, saveOtpAccessControls, retryCloudSyncAfterPolicyChange } from "./cloud.js";
import { validateOtpAccessControls } from "./otp-access-validation.js";
import "./otp-access-settings.css";

const makeDefaults = () => ({
  trainingMode: { requireOtp: true, recipientPhone: "" },
  posItemAdd: { requireOtp: false, recipientPhone: "" },
  posItemDelete: { requireOtp: true, recipientPhone: "" },
  grnDelete: { requireOtp: false, recipientPhone: "" },
});

const controls = [
  { key: "trainingMode", title: "POS training mode", detail: "Verify before opening the isolated training POS.", defaultOtp: true },
  { key: "posItemDelete", title: "Void bill items", detail: "Verify before deleting an item, reducing its quantity, or cancelling a table bill.", defaultOtp: true },
  { key: "grnDelete", title: "Delete a GRN", detail: "Verify before removing a receipt from the register.", defaultOtp: false },
];

function normalize(value = {}) {
  const defaults = makeDefaults();
  return Object.fromEntries(controls.map(({ key }) => [key, {
    ...defaults[key], ...(value?.[key] || {}),
    requireOtp: value?.[key]?.requireOtp ?? defaults[key].requireOtp,
    recipientPhone: String(value?.[key]?.recipientPhone || ""),
  }]));
}

export function OtpAccessSettings({ activeStore, canManage, notify, onBack }) {
  const storeId = String(activeStore?.id || "");
  const stateKey = `vestora-security-controls-${storeId}`;
  const [saved] = useBusinessState(stateKey, makeDefaults);
  const [draft, setDraft] = useState(() => normalize(saved));
  const [saving, setSaving] = useState(false);
  const [provider, setProvider] = useState(null);
  const [checking, setChecking] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveConfirmed, setSaveConfirmed] = useState(false);
  const [savingKey, setSavingKey] = useState("");
  const hasUnsavedChanges = JSON.stringify(normalize(draft)) !== JSON.stringify(normalize(saved));
  const previousSaved = useRef(normalize(saved));
  const previousStoreId = useRef(storeId);
  const retriedDisabledPolicy = useRef("");
  const saveQueue = useRef(Promise.resolve());
  const queuedValues = useRef(new Map());
  const pendingSaves = useRef(0);
  const latestSaved = useRef(normalize(saved));

  useEffect(() => {
    if (!storeId || saved?.posItemDelete?.requireOtp !== false || retriedDisabledPolicy.current === storeId) return;
    // A bill draft rejected before this page loaded can still be pending after
    // the policy was turned off in another tab or an earlier visit.
    retriedDisabledPolicy.current = storeId;
    retryCloudSyncAfterPolicyChange().catch(() => {});
  }, [storeId, saved?.posItemDelete?.requireOtp]);

  async function checkProvider() {
    if (!canManage || !storeId || checking) return;
    setChecking(true);
    try {
      setProvider(await cloudApiRequest(`action-otp/status/${encodeURIComponent(storeId)}`));
    } catch (error) {
      setProvider({ ready: false, message: error.message || "Could not check the WhatsApp sender. Please try again." });
    } finally { setChecking(false); }
  }

  useEffect(() => {
    setProvider(null);
    if (!canManage || !storeId) return;
    let active = true;
    setChecking(true);
    cloudApiRequest(`action-otp/status/${encodeURIComponent(storeId)}`)
      .then((result) => { if (active) setProvider(result); })
      .catch((error) => { if (active) setProvider({ ready: false, message: error.message || "Could not check the WhatsApp sender. Please try again." }); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [canManage, storeId]);

  useEffect(() => {
    const currentSaved = normalize(saved);
    setDraft((current) => {
      if (previousStoreId.current !== storeId) return currentSaved;
      return Object.fromEntries(controls.map(({ key }) => [key,
        JSON.stringify(current[key]) === JSON.stringify(previousSaved.current[key]) ? currentSaved[key] : current[key],
      ]));
    });
    previousSaved.current = currentSaved;
    latestSaved.current = currentSaved;
    previousStoreId.current = storeId;
  }, [saved, storeId]);

  function update(key, field, value) {
    setSaveError("");
    setSaveConfirmed(false);
    setDraft((current) => ({ ...current, [key]: { ...current[key], [field]: value } }));
  }

  function persistControl(key, next, announcement = "") {
    if (!canManage || !storeId) return Promise.resolve(false);
    const validationError = validateOtpAccessControls({ [key]: next });
    if (validationError) {
      setSaveError(validationError);
      return Promise.resolve(false);
    }
    const queueKey = `${storeId}:${key}`;
    const signature = JSON.stringify(next);
    if (queuedValues.current.get(queueKey)?.signature === signature) return queuedValues.current.get(queueKey).promise;
    pendingSaves.current += 1;
    setSaving(true);
    setSaveError("");
    setSaveConfirmed(false);
    const request = saveQueue.current.catch(() => {}).then(async () => {
      setSavingKey(key);
      try {
        await saveOtpAccessControls(storeId, { [key]: next });
        setSaveError("");
        setSaveConfirmed(true);
        if (announcement) notify(announcement);
        retryCloudSyncAfterPolicyChange().catch(() => {});
        return true;
      } catch (error) {
        setDraft((current) => JSON.stringify(current[key]) === signature
          ? { ...current, [key]: { ...current[key], requireOtp: latestSaved.current[key]?.requireOtp ?? current[key].requireOtp } }
          : current);
        const message = `This setting was not changed on the server. ${error.message || "Please try again."}`;
        setSaveError(message);
        notify(message, 9000);
        return false;
      } finally {
        if (queuedValues.current.get(queueKey)?.signature === signature) queuedValues.current.delete(queueKey);
        pendingSaves.current -= 1;
        if (!pendingSaves.current) { setSaving(false); setSavingKey(""); }
      }
    });
    queuedValues.current.set(queueKey, { signature, promise: request });
    saveQueue.current = request;
    return request;
  }

  function toggle(key, requireOtp) {
    if (!canManage) return;
    const next = { ...draft[key], requireOtp };
    const validationError = validateOtpAccessControls({ [key]: next });
    if (validationError) { setSaveError(validationError); return; }
    update(key, "requireOtp", requireOtp);
    persistControl(key, next, `${controls.find((entry) => entry.key === key)?.title || "OTP"} verification ${requireOtp ? "enabled" : "disabled"} for this branch.`);
  }

  function savePhone(key) {
    if (!canManage || draft[key].recipientPhone === normalize(saved)[key].recipientPhone) return Promise.resolve(true);
    return persistControl(key, draft[key]);
  }

  async function leave() {
    const changed = controls.filter(({ key }) => JSON.stringify(draft[key]) !== JSON.stringify(normalize(saved)[key]));
    const validationError = validateOtpAccessControls(Object.fromEntries(changed.map(({ key }) => [key, draft[key]])));
    if (validationError) { setSaveError(validationError); return; }
    const results = await Promise.all(changed.map(({ key }) => persistControl(key, draft[key])));
    if (results.every(Boolean)) onBack();
  }

  return <section className="screen settings-detail-screen otp-access-screen">
    <button className="settings-back-button" type="button" onClick={leave}><ArrowLeft size={17} /> Back to settings</button>
    <div className="panel settings-detail-panel otp-access-panel">
      <header className="otp-access-heading"><span className="otp-access-icon"><ShieldCheck size={22} /></span><div><span>Security / authorization</span><h2>OTP &amp; access controls</h2><p>Choose which actions require a WhatsApp verification code and where each code is sent.</p></div></header>
      {!canManage && <p className="otp-access-readonly">Only a restaurant administrator can change these controls.</p>}
      {canManage && <section className="otp-provider-status" aria-label="WhatsApp OTP sender status">
        <div><h3>WhatsApp OTP sender</h3><p>{provider ? (provider.ready ? "Sender and authentication template are ready. Delivery is confirmed when a requested code arrives." : provider.message) : "Check the backend sender and Meta authentication template before requesting a code."}</p>
          {provider?.templateName && <small>Template: {provider.templateName}{provider.templateStatus ? ` · ${provider.templateStatus}` : ""}</small>}
        </div>
        <button type="button" className="otp-access-save" disabled={checking} onClick={checkProvider}>{checking ? "Checking…" : "Check connection"}</button>
      </section>}
      <div className="otp-access-cards">
        {controls.map(({ key, title, detail, defaultOtp }) => <article className="otp-access-card" key={key}>
          <div className="otp-access-card-heading"><span className="otp-access-card-icon"><LockKeyhole size={17} /></span><div><h3>{title}</h3><p>{detail}</p></div></div>
          <label className="otp-access-toggle"><input type="checkbox" checked={Boolean(draft[key].requireOtp)} onChange={(event) => toggle(key, event.target.checked)} disabled={!canManage} /><span>Require OTP</span><strong>{savingKey === key ? "Saving…" : `${draft[key].requireOtp ? "On" : "Off"}${draft[key].requireOtp !== saved?.[key]?.requireOtp ? " · Pending" : ""}`}</strong></label>
          <label className="otp-access-phone"><span>Send code to WhatsApp number</span><input type="tel" autoComplete="tel" value={draft[key].recipientPhone} onChange={(event) => update(key, "recipientPhone", event.target.value.slice(0, 30))} onBlur={() => savePhone(key)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} placeholder="+91 98765 43210" disabled={!canManage} /></label>
          <small className="otp-access-help">{draft[key].requireOtp ? (key === "trainingMode" ? "Optional: leave blank to send the code to the cashier's staff mobile number." : "A code is sent to this approver before the action continues.") : `OTP is not required. ${defaultOtp ? "Turn it on to protect this action." : "The action opens immediately."}`}</small>
        </article>)}
      </div>
      <div className="otp-access-provider-note"><MessageCircle size={17} /><span>Security OTPs use a separate backend Meta sender and an approved Authentication template. The store’s WhatsApp billing connection does not send these codes. Keep the Meta access token on the backend.</span></div>
      <footer className="otp-access-footer" role="status"><span>{saveError || (saving ? "Saving to the server…" : hasUnsavedChanges ? "Number changes save when you leave the field." : saveConfirmed ? "Saved to the server." : `Changes save automatically for ${activeStore?.name || "this business"} / ${activeStore?.branch || "this branch"}.`)}</span></footer>
    </div>
  </section>;
}
