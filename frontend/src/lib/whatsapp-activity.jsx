import React, { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { activityContactLabel, activityTime, businessAppActions, businessAppProgress, businessAppSyncLabel, createBusinessActivityReader, emptyBusinessActivity } from "./whatsapp-activity";

function ContactIdentity({ contact }) {
  return <dl className="wa-contact-identity">
    {[["Phone", contact.phoneNumber], ["WhatsApp user ID", contact.userId], ["Parent user ID", contact.parentUserId], ["Username", contact.username]].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

export function BusinessAppMessage({ message }) {
  const source = { echo: "Business app", history: "Shared history", incoming: "Received activity" }[message.source] || "WhatsApp activity";
  const direction = { outgoing: "Sent", outbound: "Sent", incoming: "Received", inbound: "Received" }[message.direction];
  return <li className="wa-activity-message" data-direction={message.direction}>
    <div className="wa-activity-meta"><span>{source}{direction ? ` · ${direction}` : ""}</span><span>{activityTime(message.timestamp)}</span></div>
    {message.revoked ? <p className="wa-muted">Message deleted in WhatsApp.</p> : <>
      {message.unsupported ? <p className="wa-muted">Unsupported message type. View it in WhatsApp Business.</p> : <>
        {message.text && <p className="wa-activity-body">{message.text}</p>}
        {message.type !== "text" && <p className="wa-muted">{message.type || "Message"}{message.filename ? ` · ${message.filename}` : ""} — view in WhatsApp Business.</p>}
        {message.caption && <p className="wa-activity-body">{message.caption}</p>}
        {!message.text && !message.caption && message.type === "text" && <p className="wa-muted">Message content unavailable.</p>}
      </>}
      {message.edited && <small>Edited in WhatsApp</small>}
    </>}
  </li>;
}

export function BusinessAppActivity({ storeId, coexistence, request }) {
  const [activity, setActivity] = useState(emptyBusinessActivity);
  const reader = useRef(null);
  useEffect(() => {
    const current = createBusinessActivityReader((action) => request(storeId, action), setActivity);
    reader.current = current;
    setActivity(emptyBusinessActivity());
    return () => current.dispose();
  }, [storeId, request]);
  const progress = businessAppProgress(coexistence.historyProgress);
  const canRead = ["syncing", "ready"].includes(coexistence.state) && !coexistence.actionRequired;
  const action = coexistence.actionRequired && (businessAppActions[coexistence.actionRequired] || "This connection needs attention from the platform administrator before automatic billing can start.");
  return <section className="panel wa-section wa-business-activity" aria-label="Business app activity">
    <div className="wa-section-heading"><h3>Business app activity</h3><span className="wa-status">{businessAppSyncLabel(coexistence.state)}</span></div>
    <p className="wa-muted">Read-only contacts and messages shared from this store’s WhatsApp Business mobile account. This activity does not create bills or provide consent to send receipts.</p>
    <dl className="wa-identity">
      <div><dt>Contacts</dt><dd>{businessAppSyncLabel(coexistence.contactsState)}</dd></div>
      <div><dt>History</dt><dd>{businessAppSyncLabel(coexistence.historyState)}{progress !== null && coexistence.historyState !== "declined" ? ` · ${progress}%` : ""}</dd></div>
      <div><dt>Historical import choice</dt><dd>{coexistence.historyImportAllowed ? "Allowed in UVPRO" : "Not allowed in UVPRO"}</dd></div>
      {coexistence.deadline && <div><dt>Synchronization deadline</dt><dd>{activityTime(coexistence.deadline)}</dd></div>}
    </dl>
    {action && <p className="wa-note" role="status">{action}</p>}
    <p className="wa-muted">A request accepted by Meta is still awaiting updates. The history choice must also match your choice in Meta.</p>
    <button type="button" className="secondary" disabled={activity.contactsLoading || !canRead} onClick={() => reader.current?.loadContacts()}><RefreshCw size={16} /> {activity.contactsLoading ? "Loading contacts…" : activity.contactsLoaded ? "Refresh activity" : "Load activity"}</button>
    {activity.contactsError && <p className="wa-error" role="alert">{activity.contactsError}</p>}
    {activity.contactsLoaded && <div className="wa-activity-grid">
      <div className="wa-activity-contacts" aria-label="Business app contacts">
        <ul>{activity.contacts.map((contact) => <li key={contact.id}><button type="button" className="secondary" aria-pressed={activity.contact?.id === contact.id} onClick={() => reader.current?.selectContact(contact.id)}>
          <strong>{activityContactLabel(contact)}</strong>{contact.phoneNumber && contact.name && <span>{contact.phoneNumber}</span>}{contact.removed && <small>Removed from Business app contacts</small>}
        </button></li>)}</ul>
        {activity.contacts.length === 0 && <p>No shared contacts or activity have arrived.</p>}
        {activity.nextContacts && <button type="button" className="secondary" disabled={activity.contactsLoading} onClick={() => reader.current?.loadContacts(activity.nextContacts)}>Load more contacts</button>}
      </div>
      <section className="wa-activity-thread" aria-label="Contact activity" aria-busy={activity.messagesLoading}>
        {activity.contact ? <>
          <h4>{activityContactLabel(activity.contact)}</h4>
          <ContactIdentity contact={activity.contact} />
          {activity.contact.removed && <p className="wa-muted">Removed from Business app contacts.</p>}
          {activity.messagesError && <div role="alert"><p className="wa-error">{activity.messagesError}</p><button type="button" className="secondary" disabled={activity.messagesLoading} onClick={() => reader.current?.loadMessages(activity.nextMessages)}>Try again</button></div>}
          {activity.nextMessages && <button type="button" className="secondary" disabled={activity.messagesLoading} onClick={() => reader.current?.loadMessages(activity.nextMessages)}>Load earlier messages</button>}
          <ol className="wa-activity-messages">{activity.messages.map((message) => <BusinessAppMessage key={message.id} message={message} />)}</ol>
          {activity.messagesLoading && <p role="status">Loading activity…</p>}
          {activity.messagesLoaded && activity.messages.length === 0 && <p>No shared messages for this contact.</p>}
        </> : <p>Select a contact to view shared activity.</p>}
      </section>
    </div>}
  </section>;
}
