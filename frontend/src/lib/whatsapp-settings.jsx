import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ExternalLink, MessageCircle, RefreshCw } from "lucide-react";
import { cloudRequestJson } from "./cloud";
import { billingMobile, launchMetaSignup, loadMetaSdk, validBillingMobile } from "./whatsapp-billing";
import { businessAppActions, businessAppSignupNotice } from "./whatsapp-activity";
import { BusinessAppActivity } from "./whatsapp-activity.jsx";
import "./whatsapp-settings.css";

export const META_WHATSAPP_SETTINGS = "Meta WhatsApp Integration";

const statusLabel = {
  disconnected: "Disconnected", connected: "Connected", pending: "Action required", reconnect: "Reconnect required",
  queued: "Queued", sending: "Sending", accepted: "Accepted by Meta", sent: "Sent", delivered: "Delivered",
  read: "Read", failed: "Failed", uncertain: "Awaiting confirmation", cancelled: "Cancelled",
};
const actionsRequired = {
  register_number: "Register this number with Meta using its six-digit two-step PIN.",
  display_name_review: "Meta is reviewing this number’s display name. Refresh its status after approval.",
  cloud_api_required: "Choose a number registered with WhatsApp Cloud API in Meta.",
  reauthorize: "Reconnect the store’s Meta account to renew its authorization.",
  ...businessAppActions,
};

async function request(storeId, action = "", method = "GET", body) {
  const response = await cloudRequestJson(`/api/cloud/whatsapp/${encodeURIComponent(storeId)}/${action}`, {
    method,
    ...(action.startsWith("activity/") ? { cache: "no-store" } : {}),
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const message = result?.error || result?.detail || (Array.isArray(result) && result[0]) || `WhatsApp request failed (${response.status}).`;
    throw new Error(message + (result?.code ? ` (${result.code})` : ""));
  }
  return result;
}

function templateKey(template) {
  return template ? `${template.name}:${template.language}` : "";
}

export function WhatsAppSettings({ store, onBack }) {
  // A store change must discard all in-memory contacts, threads and signup state.
  return <WhatsAppStoreSettings key={store.id} store={store} onBack={onBack} />;
}

function WhatsAppStoreSettings({ store, onBack }) {
  const storeId = store.id;
  const [settings, setSettings] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [chosen, setChosen] = useState("");
  const [autoSend, setAutoSend] = useState(false);
  const [history, setHistory] = useState(null);
  const [page, setPage] = useState(1);
  const [testNumber, setTestNumber] = useState("");
  const [testOptIn, setTestOptIn] = useState(false);
  const [pin, setPin] = useState("");
  const [sdk, setSdk] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [showSignupNotice, setShowSignupNotice] = useState(false);
  const [noticeAccepted, setNoticeAccepted] = useState(false);
  const [historyImportAllowed, setHistoryImportAllowed] = useState(false);
  const session = useRef(null);

  function applySettings(data) {
    setSettings(data);
    setChosen(templateKey(data.template));
    setAutoSend(data.autoSend);
  }

  useEffect(() => {
    let active = true;
    request(storeId).then((data) => {
      if (active) applySettings(data);
    }).catch((failure) => {
      if (active) setError(failure.message);
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; session.current?.abort(); };
  }, [storeId]);

  const appId = settings?.signup?.appId;
  const graphVersion = settings?.signup?.graphVersion;
  useEffect(() => {
    if (!appId || !graphVersion) return undefined;
    let active = true;
    loadMetaSdk({ appId, graphVersion }).then((api) => {
      if (active) setSdk(api);
    }).catch((failure) => {
      if (active) setError(failure.message);
    });
    return () => { active = false; };
  }, [appId, graphVersion]);

  async function run(action, success = "") {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await action();
      setFeedback(success);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  function connect() {
    const businessAppEnabled = settings.signup.coexistenceEnabled !== false;
    if (businessAppEnabled && !noticeAccepted) return;
    const notice = businessAppEnabled ? businessAppSignupNotice(noticeAccepted, historyImportAllowed) : {};
    setShowSignupNotice(false);
    run(async () => {
      session.current = new AbortController();
      // Launch synchronously within the click, so the browser permits Meta's popup.
      const [authorization, { sessionId }] = await Promise.all([
        launchMetaSignup(sdk, settings.signup.configId, session.current.signal, { businessAppEnabled }),
        request(storeId, "signup/", "POST", notice),
      ]).catch((failure) => {
        session.current.abort();
        throw failure;
      });
      if (session.current.signal.aborted) return;
      applySettings(await request(storeId, "signup/complete/", "POST", { sessionId, ...authorization }));
      setTemplates([]);
    });
  }

  async function loadHistory(nextPage = page) {
    setHistory(await request(storeId, `history/?page=${nextPage}`));
    setPage(nextPage);
  }

  const connected = settings?.status === "connected";
  const coexistence = settings?.coexistence?.mode === "business_app" ? settings.coexistence : null;
  const billingReady = !coexistence || (coexistence.state === "ready" && !coexistence.actionRequired);
  const templateChoices = settings?.template && !templates.some((template) => templateKey(template) === templateKey(settings.template))
    ? [settings.template, ...templates] : templates;
  const selected = templateChoices.find((template) => templateKey(template) === chosen);
  return (
    <section className="screen settings-detail-screen whatsapp-settings" aria-busy={busy}>
      <button type="button" className="settings-back-button" onClick={onBack}><ChevronLeft size={17} /> Back to settings</button>
      <header className="panel wa-connection">
        <div className="wa-heading">
          <span className="settings-card-icon"><MessageCircle size={22} /></span>
          <div><h2>{META_WHATSAPP_SETTINGS}</h2><p>{store.name}{store.branch ? ` / ${store.branch}` : ""}</p></div>
          {settings && <span className="wa-status" data-state={settings.status}>{statusLabel[settings.status]}</span>}
        </div>
        {error && <p role="alert" className="wa-error">{error}</p>}
        {feedback && <p role="status">{feedback}</p>}
        {!settings && !busy && <button type="button" className="secondary" onClick={() => run(async () => applySettings(await request(storeId)))}>Retry</button>}
        {settings && <>
          <dl className="wa-identity">
            <div><dt>Connected business</dt><dd>{settings.businessName || "—"}</dd></div>
            <div><dt>Registered WhatsApp number</dt><dd>{settings.registeredNumber || "—"}</dd></div>
            <div><dt>Approved display name</dt><dd>{settings.displayName || "—"}</dd></div>
          </dl>
          {settings.actionRequired && <p className="wa-note">{actionsRequired[settings.actionRequired] || "This connection needs attention from the platform administrator."}</p>}
          {!settings.signup && <p className="wa-note">The platform administrator needs to configure Meta Embedded Signup.</p>}
          {settings.signup?.coexistenceEnabled === false && <p className="wa-note">Connecting a WhatsApp Business mobile account is not yet enabled for this platform. You can still authorize an ordinary Cloud API account in Meta.</p>}
          <div className="wa-actions">
            <button type="button" className="primary" disabled={busy || !settings.signup || !sdk} onClick={() => {
              if (settings.signup.coexistenceEnabled === false) { connect(); return; }
              setNoticeAccepted(false);
              setHistoryImportAllowed(false);
              setShowSignupNotice(true);
            }}>
              <ExternalLink size={16} /> {settings.status === "disconnected" ? "Connect Meta Account" : "Reconnect Meta Account"}
            </button>
            {settings.status !== "disconnected" && <>
              <button type="button" className="secondary" disabled={busy} onClick={() => run(async () => applySettings(await request(storeId, "verify/", "POST", {})))}><RefreshCw size={16} /> Refresh connection</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setConfirmDisconnect(true)}>Disconnect</button>
            </>}
          </div>
          {showSignupNotice && <form className="wa-signup-notice" aria-label="Business app data notice" onSubmit={(event) => {
            event.preventDefault();
            connect();
          }}>
            <h3>Before you continue to Meta</h3>
            <p>If you connect your existing WhatsApp Business mobile account, UVPRO synchronizes its contacts and new message activity for authorized store administrators to view here. This does not create sales or give permission to send receipts.</p>
            <p>Historical message sharing is optional. Keep it off in Meta unless you choose to import it below. Use the same choice in both places.</p>
            <label className="wa-check"><input type="checkbox" checked={noticeAccepted} onChange={(event) => setNoticeAccepted(event.target.checked)} /> I understand the contact and new-message synchronization if I connect a Business mobile account.</label>
            <label className="wa-check"><input type="checkbox" checked={historyImportAllowed} onChange={(event) => setHistoryImportAllowed(event.target.checked)} /> Also allow import of the message history I choose to share in Meta (optional).</label>
            <p><a href="/legal/whatsapp-privacy.html" target="_blank" rel="noopener noreferrer">Privacy policy</a> · <a href="/legal/whatsapp-data-deletion.html" target="_blank" rel="noopener noreferrer">Data deletion</a></p>
            <div className="wa-actions">
              <button type="button" className="secondary" onClick={() => setShowSignupNotice(false)}>Cancel</button>
              <button type="submit" className="primary" disabled={busy || !sdk || !noticeAccepted}><ExternalLink size={16} /> Continue to Meta</button>
            </div>
          </form>}
          {confirmDisconnect && <div className="wa-inline" role="group" aria-label="Confirm disconnect">
            <p>Disconnect this store and cancel its queued messages?</p>
            <button type="button" className="secondary" disabled={busy} onClick={() => setConfirmDisconnect(false)}>Keep connected</button>
            <button type="button" className="primary" disabled={busy} onClick={() => run(async () => {
              applySettings(await request(storeId, "disconnect/", "POST", {}));
              setConfirmDisconnect(false);
              setTemplates([]);
              if (history) await loadHistory(1);
            }, "Store disconnected.")}>Confirm disconnect</button>
          </div>}
          {!coexistence && settings.actionRequired === "register_number" && <form className="wa-inline" onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              try { applySettings(await request(storeId, "verify/", "POST", { pin })); }
              finally { setPin(""); }
            });
          }}>
            <label>Registration PIN<input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(event) => setPin(event.target.value.replace(/[^0-9]/g, ""))} /></label>
            <button type="submit" className="primary" disabled={busy || pin.length !== 6}>Register number</button>
          </form>}
        </>}
      </header>

      {connected && <div className="wa-settings-grid">
        <form className="panel wa-section" onSubmit={(event) => {
          event.preventDefault();
          if (autoSend && !billingReady) return;
          run(async () => applySettings(await request(storeId, "", "PATCH", {
            autoSend,
            ...(selected && (autoSend || chosen !== templateKey(settings.template))
              ? { templateName: selected.name, templateLanguage: selected.language } : {}),
          })), "Billing settings saved.");
        }}>
          <div className="wa-section-heading"><h3>Message template settings</h3><button type="button" className="secondary" disabled={busy} onClick={() => run(async () => setTemplates(await request(storeId, "templates/")))}>Load approved templates</button></div>
          <label>Utility receipt template<select value={chosen} onChange={(event) => setChosen(event.target.value)}>
            <option value="" disabled>Choose a template</option>
            {templateChoices.map((template) => <option key={templateKey(template)} value={templateKey(template)}>{template.name} · {template.language}</option>)}
          </select></label>
          {selected?.body && <p className="wa-template-preview">{selected.body}</p>}
          {!billingReady && <p className="wa-note">Complete the Business app synchronization before enabling automatic bills or sending a test.</p>}
          <label className="wa-check"><input type="checkbox" checked={autoSend} disabled={!selected || (!billingReady && !autoSend)} onChange={(event) => setAutoSend(event.target.checked)} /> Enable automatic WhatsApp billing</label>
          <button type="submit" className="primary" disabled={busy || (autoSend && (!selected || !billingReady))}>Save billing settings</button>
        </form>
        <form className="panel wa-section" onSubmit={(event) => {
          event.preventDefault();
          if (!billingReady) return;
          run(async () => {
            await request(storeId, "test/", "POST", { recipient: testNumber, optIn: testOptIn });
            setTestOptIn(false);
            await loadHistory(1);
          }, "Test message queued. Check Message history for delivery.");
        }}>
          <h3>Send test message</h3>
          <label>Recipient’s WhatsApp number<input type="tel" autoComplete="off" value={testNumber} placeholder="Include country code for international numbers" onChange={(event) => {
            setTestNumber(billingMobile(event.target.value));
            setTestOptIn(false);
          }} /></label>
          <label className="wa-check"><input type="checkbox" checked={testOptIn} onChange={(event) => setTestOptIn(event.target.checked)} /> Recipient agreed to this test</label>
          <button type="submit" className="primary" disabled={busy || !billingReady || !settings.template || !validBillingMobile(testNumber) || !testOptIn}>Queue test message</button>
        </form>
      </div>}

      {coexistence && settings.status !== "disconnected" && <BusinessAppActivity key={`${storeId}:${settings.status}:${settings.registeredNumber}:${coexistence.deadline || ""}:${coexistence.state}:${coexistence.actionRequired || ""}`} storeId={storeId} coexistence={coexistence} request={request} />}

      {settings && <section className="panel wa-section">
        <div className="wa-section-heading"><h3>Message history</h3><button type="button" className="secondary" disabled={busy} onClick={() => run(() => loadHistory())}><RefreshCw size={16} /> {history ? "Refresh history" : "Load history"}</button></div>
        {history && <>
          <div className="wa-table"><table>
            <thead><tr><th scope="col">Receipt</th><th scope="col">Recipient</th><th scope="col">Queued</th><th scope="col">Status</th><th scope="col">Meta message ID</th><th scope="col">Action</th></tr></thead>
            <tbody>{history.messages.map((message) => <tr key={message.id}>
              <td>{message.invoice}</td><td>{message.recipient}</td><td>{new Date(message.createdAt).toLocaleString()}</td>
              <td>{statusLabel[message.status]}{message.errorCode && <small>{message.errorCode}</small>}</td>
              <td className="wa-message-id" title={message.metaMessageId || ""}>{message.metaMessageId || "—"}</td>
              <td>{message.status === "failed" && <button type="button" className="secondary" disabled={busy || !connected || !billingReady} onClick={() => run(async () => {
                await request(storeId, `history/${message.id}/resend/`, "POST", {});
                await loadHistory();
              }, "Receipt queued for resend.")}>Resend</button>}</td>
            </tr>)}{history.messages.length === 0 && <tr><td colSpan={6}>No store WhatsApp messages yet.</td></tr>}</tbody>
          </table></div>
          {(page > 1 || history.hasNext) && <div className="wa-actions">
            <button type="button" className="secondary" disabled={busy || page === 1} onClick={() => run(() => loadHistory(page - 1))}>Previous</button>
            <span>Page {page}</span>
            <button type="button" className="secondary" disabled={busy || !history.hasNext} onClick={() => run(() => loadHistory(page + 1))}>Next</button>
          </div>}
          {history.legacyMessages.length > 0 && <details className="wa-legacy">
            <summary>Earlier WhatsApp receipts</summary>
            <div className="wa-table"><table><thead><tr><th scope="col">Bill</th><th scope="col">Status</th><th scope="col">Meta message ID</th></tr></thead>
              <tbody>{history.legacyMessages.map((message) => <tr key={message.invoice}><td>{message.invoice}</td><td>{statusLabel[message.status] || message.status}</td><td className="wa-message-id" title={message.metaMessageId}>{message.metaMessageId || "—"}</td></tr>)}</tbody>
            </table></div>
          </details>}
        </>}
      </section>}
    </section>
  );
}
