import { test } from "node:test";
import assert from "node:assert/strict";
import { activityContact, activityContactLabel, activityMessage, activityTime, businessAppProgress, businessAppSignupNotice, businessAppSyncLabel, createBusinessActivityReader, emptyBusinessActivity } from "./whatsapp-activity.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  const requests = [];
  const snapshots = [];
  let state = emptyBusinessActivity();
  const reader = createBusinessActivityReader((path) => {
    const pending = deferred();
    requests.push({ path, ...pending });
    return pending.promise;
  }, (next) => { state = next; snapshots.push(next); });
  return { reader, requests, snapshots, get state() { return state; } };
}
async function contacts(f, items = [{ id: "a", name: "First contact" }, { id: "b", userId: "91.opaque-user" }], nextCursor = null) {
  const pending = f.reader.loadContacts();
  f.requests.at(-1).resolve({ contacts: items, nextCursor });
  await pending;
}

test("signup requires explicit notice acknowledgement and never opts into history by default", () => {
  for (const value of [false, undefined, null, "true", 1]) assert.throws(() => businessAppSignupNotice(value, true), /Acknowledge/);
  assert.deepEqual(businessAppSignupNotice(true), { businessAppNoticeAccepted: true, historyImportAllowed: false, noticeVersion: "coexistence-v1" });
  assert.equal(businessAppSignupNotice(true, true).historyImportAllowed, true);
  assert.equal(businessAppSignupNotice(true, "true").historyImportAllowed, false);
});

test("accepted requests are not shown as completed synchronization", () => {
  assert.match(businessAppSyncLabel("accepted"), /awaiting updates/);
  assert.equal(businessAppSyncLabel("updates_received"), "Updates received");
  assert.equal(businessAppSyncLabel("unexpected server text"), "Status unavailable");
  for (const value of [undefined, null, -1, 101, NaN, "100"]) assert.equal(businessAppProgress(value), null);
  assert.equal(businessAppProgress(100), 100);
  assert.equal(activityTime("invalid"), "Time unavailable");
});

test("keeps international and opaque identities separate and ignores excess response fields", () => {
  const contact = activityContact({ id: "c", phoneNumber: "+447700900123", userId: "44.opaque-ID", parentUserId: "parent.identity", username: "shop.customer", rawCallback: "private", name: {} });
  assert.equal(contact.phoneNumber, "+447700900123");
  assert.equal(contact.userId, "44.opaque-ID");
  assert.equal(contact.parentUserId, "parent.identity");
  assert.equal(activityContactLabel(contact), "+447700900123");
  assert.equal("rawCallback" in contact, false);
  assert.equal(activityContactLabel(activityContact({ userId: "91.only-a-business-id" })), "91.only-a-business-id");
});

test("removes revoked content and attachment metadata before keeping a message in view state", () => {
  const message = activityMessage({ id: "m", type: "image", revoked: true, text: "secret text", caption: "secret caption", filename: "secret.pdf", mediaUrl: "https://private.example", rawCallback: "private" });
  assert.equal(message.text, "");
  assert.equal(message.caption, "");
  assert.equal(message.filename, "");
  assert.equal(message.revoked, true);
  assert.equal("mediaUrl" in message, false);
  assert.equal("rawCallback" in message, false);
});

test("paginates contacts by supplied cursor without duplicate or invalid page requests", async () => {
  const f = fixture();
  await contacts(f, [{ id: "a", phoneNumber: "+447700900123" }], "next/cursor");
  assert.equal(f.requests[0].path, "activity/contacts/");
  await f.reader.loadContacts("wrong-cursor");
  assert.equal(f.requests.length, 1);
  const next = f.reader.loadContacts(f.state.nextContacts);
  await f.reader.loadContacts(f.state.nextContacts);
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].path, "activity/contacts/?cursor=next%2Fcursor");
  f.requests[1].resolve({ contacts: [{ id: "a" }, { id: "b", userId: "91.opaque" }], nextCursor: null });
  await next;
  assert.deepEqual(f.state.contacts.map((item) => item.id), ["a", "b"]);
  assert.equal(f.state.contacts[0].phoneNumber, "+447700900123");
  assert.equal(f.state.nextContacts, null);
});

test("switching contact immediately clears the old thread and rejects its late response", async () => {
  const f = fixture();
  await contacts(f);
  const old = f.reader.selectContact("a");
  const current = f.reader.selectContact("b");
  assert.equal(f.state.contact.id, "b");
  assert.deepEqual(f.state.messages, []);
  f.requests[2].resolve({ contact: { id: "b", userId: "91.opaque-user" }, messages: [{ id: "b-message", text: "Current", timestamp: "2026-11-19T11:00:00Z" }], nextCursor: null });
  await current;
  f.requests[1].resolve({ contact: { id: "a" }, messages: [{ id: "a-message", text: "Wrong contact" }] });
  await old;
  assert.equal(f.state.contact.id, "b");
  assert.deepEqual(f.state.messages.map((item) => item.text), ["Current"]);
});

test("refreshing contacts invalidates an in-flight thread and clears all thread content", async () => {
  const f = fixture();
  await contacts(f);
  const thread = f.reader.selectContact("a");
  const refresh = f.reader.loadContacts();
  assert.equal(f.state.contact, null);
  f.requests[1].resolve({ contact: { id: "a" }, messages: [{ id: "old", text: "Stale" }] });
  await thread;
  assert.deepEqual(f.state.messages, []);
  f.requests[2].resolve({ contacts: [], nextCursor: null });
  await refresh;
  assert.equal(f.state.contact, null);
});

test("ignores all responses and stops further requests after the store view is disposed", async () => {
  const f = fixture();
  const pending = f.reader.loadContacts();
  const count = f.snapshots.length;
  f.reader.dispose();
  f.requests[0].resolve({ contacts: [{ id: "other-store", name: "Private" }] });
  await pending;
  await f.reader.loadContacts();
  await f.reader.selectContact("other-store");
  assert.equal(f.snapshots.length, count);
  assert.equal(f.requests.length, 1);
});

test("rejects a contact-mismatched response without exposing its content or a raw server error", async () => {
  const f = fixture();
  await contacts(f);
  const pending = f.reader.selectContact("a");
  f.requests[1].resolve({ contact: { id: "b", name: "Other identity" }, messages: [{ id: "bad", text: "Private" }] });
  await pending;
  assert.equal(f.state.contact.id, "a");
  assert.deepEqual(f.state.messages, []);
  assert.match(f.state.messagesError, /Could not load/);
  const retry = f.reader.loadMessages();
  f.requests[2].reject(new Error("https://graph.facebook.com/private?token=secret"));
  await retry;
  assert.equal(JSON.stringify(f.state).includes("secret"), false);
});

test("older message pages sort chronologically and cannot resurrect revoked content or overwrite edits", async () => {
  const f = fixture();
  await contacts(f);
  const first = f.reader.selectContact("a");
  f.requests[1].resolve({ contact: { id: "a" }, messages: [
    { id: "revoked", timestamp: 30, revoked: true, text: "hidden" },
    { id: "edited", timestamp: 20, edited: true, text: "Latest edit" },
  ], nextCursor: "older" });
  await first;
  const older = f.reader.loadMessages(f.state.nextMessages);
  assert.equal(f.requests[2].path, "activity/contacts/a/messages/?cursor=older");
  f.requests[2].resolve({ contact: { id: "a" }, messages: [
    { id: "revoked", timestamp: 30, text: "Must not reappear" },
    { id: "edited", timestamp: 20, text: "Original text" },
    { id: "oldest", timestamp: 10, text: "Earlier" },
  ], nextCursor: null });
  await older;
  assert.deepEqual(f.state.messages.map((item) => item.id), ["oldest", "edited", "revoked"]);
  assert.equal(f.state.messages[1].text, "Latest edit");
  assert.equal(f.state.messages[2].text, "");
  assert.equal(f.state.messages[2].revoked, true);
});

test("a later observed revoke removes already displayed content", async () => {
  const f = fixture();
  await contacts(f);
  const first = f.reader.selectContact("a");
  f.requests[1].resolve({ contact: { id: "a" }, messages: [{ id: "m", text: "Visible before revoke", timestamp: 10 }], nextCursor: "older" });
  await first;
  const next = f.reader.loadMessages("older");
  f.requests[2].resolve({ contact: { id: "a" }, messages: [{ id: "m", revoked: true, text: "Deleted", timestamp: 10 }], nextCursor: null });
  await next;
  assert.equal(f.state.messages[0].text, "");
  assert.equal(f.state.messages[0].revoked, true);
});
