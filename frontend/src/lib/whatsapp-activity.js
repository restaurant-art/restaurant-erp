export const businessAppNoticeVersion = "coexistence-v1";

export function businessAppSignupNotice(accepted, historyImportAllowed = false) {
  if (accepted !== true) throw new Error("Acknowledge the Business app data notice before continuing.");
  return { businessAppNoticeAccepted: true, historyImportAllowed: historyImportAllowed === true, noticeVersion: businessAppNoticeVersion };
}

const syncLabels = {
  disabled: "Not enabled", action_required: "Action required", syncing: "Synchronization in progress", ready: "Ready",
  pending: "Not requested yet", requesting: "Request in progress", accepted: "Requested — awaiting updates",
  updates_received: "Updates received", complete: "History sharing complete", declined: "History sharing declined",
  uncertain: "Confirmation needed", mismatch: "Sharing choices need attention", expired: "Synchronization window expired", failed: "Needs attention",
};
export const businessAppActions = {
  coex_not_enabled: "Business app synchronization is not yet enabled for this platform. Automatic bills from this mobile account remain off.",
  coex_reconcile: "The connection needs an administrator to check its synchronization before automatic billing can start. Do not repeat the history import.",
  coex_sync_expired: "The synchronization window has expired. Ask the platform administrator to check this connection before trying setup again.",
  coex_history_mismatch: "Your UVPRO and Meta history-sharing choices do not match. Ask the platform administrator to check them. Historical messages are not imported without permission.",
  reauthorize: "Reconnect the store’s Meta account to renew its authorization.",
};

export function businessAppSyncLabel(value) { return syncLabels[value] || "Status unavailable"; }
export function businessAppProgress(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? Math.round(value) : null;
}

function text(value) { return typeof value === "string" ? value : ""; }
export function activityTimestamp(value) {
  if (typeof value === "number" || (typeof value === "string" && /^\d+(\.\d+)?$/.test(value))) return Number(value) * 1000;
  return Date.parse(value);
}
export function activityTime(value) {
  const time = activityTimestamp(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : "Time unavailable";
}
export function activityContact(contact) {
  return Object.fromEntries(["id", "name", "phoneNumber", "userId", "parentUserId", "username", "lastMessageAt"].map((key) => [key, text(contact?.[key])]).concat([["removed", contact?.removed === true]]));
}
export function activityContactLabel(contact) { return contact.name || contact.phoneNumber || contact.username || contact.userId || contact.parentUserId || "Contact"; }

export function activityMessage(message) {
  const revoked = message?.revoked === true;
  return {
    ...Object.fromEntries(["id", "metaMessageId", "source", "direction", "type"].map((key) => [key, text(message?.[key])])),
    timestamp: typeof message?.timestamp === "number" ? message.timestamp : text(message?.timestamp),
    text: revoked ? "" : text(message?.text), caption: revoked ? "" : text(message?.caption), filename: revoked ? "" : text(message?.filename),
    edited: message?.edited === true, revoked, unsupported: message?.unsupported === true,
  };
}

function mergeRows(previous, next, normalize, messages = false) {
  const rows = new Map(previous.map((item) => [item.id, item]));
  for (const raw of next) {
    const item = normalize(raw);
    if (!item.id) continue;
    // An older page must not resurrect a revoked message or replace a newer edit.
    if (!rows.has(item.id) || (messages && item.revoked)) rows.set(item.id, item);
  }
  const result = [...rows.values()];
  return messages ? result.sort((a, b) => (activityTimestamp(a.timestamp) || 0) - (activityTimestamp(b.timestamp) || 0) || a.id.localeCompare(b.id)) : result;
}

export function emptyBusinessActivity() {
  return { contacts: [], nextContacts: null, contactsLoaded: false, contactsLoading: false, contactsError: "", contact: null,
    messages: [], nextMessages: null, messagesLoaded: false, messagesLoading: false, messagesError: "" };
}

// This reader owns only in-memory data for one mounted store/connection view.
// Its generations discard requests completed after a refresh, contact switch or unmount.
export function createBusinessActivityReader(fetchPage, update) {
  let state = emptyBusinessActivity();
  let active = true;
  let contactsVersion = 0;
  let messagesVersion = 0;
  function publish(patch) { if (active) { state = { ...state, ...patch }; update(state); } }
  const query = (cursor) => cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  async function loadContacts(cursor = null) {
    if (!active || state.contactsLoading || (cursor && cursor !== state.nextContacts)) return;
    const version = ++contactsVersion;
    if (!cursor) {
      messagesVersion++;
      publish({ ...emptyBusinessActivity(), contactsLoading: true });
    } else publish({ contactsLoading: true, contactsError: "" });
    try {
      const page = await fetchPage(`activity/contacts/${query(cursor)}`);
      if (!active || version !== contactsVersion) return;
      if (!Array.isArray(page?.contacts)) throw new Error("Invalid activity response.");
      publish({ contacts: mergeRows(state.contacts, page.contacts, activityContact), nextContacts: text(page.nextCursor) || null, contactsLoaded: true });
    } catch {
      if (active && version === contactsVersion) publish({ contactsError: "Could not load Business app contacts. Try again." });
    } finally {
      if (active && version === contactsVersion) publish({ contactsLoading: false });
    }
  }
  async function loadMessages(cursor = null) {
    if (!active || !state.contact || state.messagesLoading || (cursor && cursor !== state.nextMessages)) return;
    const contactId = state.contact.id;
    const version = ++messagesVersion;
    publish({ messagesLoading: true, messagesError: "" });
    try {
      const page = await fetchPage(`activity/contacts/${encodeURIComponent(contactId)}/messages/${query(cursor)}`);
      if (!active || version !== messagesVersion) return;
      if (page?.contact?.id !== contactId || !Array.isArray(page.messages)) throw new Error("Invalid activity response.");
      publish({ contact: activityContact(page.contact), messages: mergeRows(state.messages, page.messages, activityMessage, true), nextMessages: text(page.nextCursor) || null, messagesLoaded: true });
    } catch {
      if (active && version === messagesVersion) publish({ messagesError: "Could not load this contact’s activity. Try again." });
    } finally {
      if (active && version === messagesVersion) publish({ messagesLoading: false });
    }
  }
  function selectContact(contactId) {
    if (!active) return Promise.resolve();
    const contact = state.contacts.find((item) => item.id === contactId);
    if (!contact) return Promise.resolve();
    messagesVersion++;
    publish({ contact, messages: [], nextMessages: null, messagesLoaded: false, messagesLoading: false, messagesError: "" });
    return loadMessages();
  }
  return { loadContacts, loadMessages, selectContact, dispose() { active = false; contactsVersion++; messagesVersion++; state = emptyBusinessActivity(); } };
}
