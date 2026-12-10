import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createSharedSync } from "./shared-sync.js";
import { isBusinessKey, stateStore, sanitize } from "./business-state.js";
import { isInventoryStateKey } from "./inventory-sync.js";
const source = readFileSync(new URL("./cloud.js", import.meta.url), "utf8").replace(/^import .*;\r?\n/gm, "").replaceAll("import.meta.env", "environment").replace(/^export /gm, "");
function device(rows, profile = { role: "super_admin", isSuperuser: true }) {
  const values = {};
  const storage = new Proxy(values, { get: (target, key) => key === "getItem" ? (k) => target[k] ?? null : key === "setItem" ? (k, v) => { target[k] = v; } : key === "removeItem" ? (k) => { delete target[k]; } : target[key] });
  values["uvpro-aws-session"] = JSON.stringify({ access_token: "mock-access", refresh_token: "mock-refresh", user: { id: "verified-user", email: "test@example.test", user_metadata: {}, app_metadata: {} } });
  const timers = [];
  const events = [];
  const requests = [];
  let revision = 0;
  const context = {
    environment: { VITE_CLOUD_PROVIDER: "aws", VITE_API_BASE_URL: "https://api.test" },
    window: { localStorage: storage, vestoraCloudStateReady: false, location: { origin: "https://api.test" }, dispatchEvent: (e) => events.push(e), setTimeout: (cb) => timers.push(cb), clearTimeout: () => {} },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    fetch: async (url, options = {}) => {
      requests.push({ url: String(url), method: options.method || "GET" });
      if (url.endsWith("/profile/")) return Response.json(profile);
      const key = new URL(url).searchParams.get("key");
      if (options.method !== "PUT") return Response.json(key ? (rows.has(key) ? [rows.get(key)] : []) : [...rows.values()]);
      const body = JSON.parse(options.body);
      if ((rows.get(body.key)?.updated_at ?? null) !== body.expectedUpdatedAt) return Response.json({ error: "Conflict" }, { status: 409 });
      const row = { state_key: body.key, state_value: body.value, updated_at: String(++revision) };
      rows.set(body.key, row); return Response.json(row);
    },
    createSharedSync, isBusinessKey, stateStore, sanitize, isInventoryStateKey,
    URL, Response, Set, Map, JSON, Promise, AbortSignal, setTimeout, clearTimeout,
    crypto: { randomUUID: () => "fe29d07c-fbe2-4872-80c9-f804869674b5" },
  };
  vm.runInNewContext(source + "\nglobalThis.adapter = { businessStorage, hydrateLocalStateFromCloud, cloudProfile, syncLocalStateToCloud, retryCloudSyncAfterPolicyChange, restoreRejectedPosDrafts, saveActivePosDraft, saveOtpAccessControls, saveKdsSettings, cloudClient, getCloudSyncStatus, subscribeBusinessState, stopCloudSync, reportCloudStartupFailure, clearCloudStartupFailure };", context);
  return { ...context.adapter, raw: storage, events, requests, context,
    ready: async () => { await context.adapter.cloudProfile(); await context.adapter.hydrateLocalStateFromCloud(); context.window.vestoraCloudStateReady = true; },
  };
}

test("a fresh browser hydrates migrated customer and credit ledgers for its branch", async () => {
  const customerKey = "vestora-customer-master-BRANCH-A";
  const settlementKey = "vestora-customer-credit-settlements-BRANCH-A";
  const customers = [{ id: "customer-1", name: "Existing customer", openingBalance: 150 }];
  const settlements = [{ id: "receipt-1", customerId: "customer-1", amount: 50 }];
  const rows = new Map([
    [customerKey, { state_key: customerKey, state_value: customers, updated_at: "r1" }],
    [settlementKey, { state_key: settlementKey, state_value: settlements, updated_at: "r2" }],
  ]);
  const a = device(rows, { role: "restaurant_admin", allowedStoreIds: ["BRANCH-A"] });
  await a.ready();
  assert.deepEqual(JSON.parse(a.raw.getItem(customerKey)), customers);
  assert.deepEqual(JSON.parse(a.raw.getItem(settlementKey)), settlements);
  assert.equal(a.getCloudSyncStatus().state, "synced");
  assert.equal(a.requests.filter((r) => r.method === "PUT").length, 0);

  const updated = [...settlements, { id: "receipt-2", customerId: "customer-1", amount: 25 }];
  a.businessStorage.setItem(settlementKey, JSON.stringify(updated));
  await a.syncLocalStateToCloud();
  const b = device(rows, { role: "restaurant_admin", allowedStoreIds: ["BRANCH-A"] });
  await b.ready();
  assert.deepEqual(JSON.parse(b.raw.getItem(settlementKey)), updated);
});

test("existing local sales targets sync to another device in the same branch", async () => {
  const rows = new Map();
  const key = "vestora-business-targets-BRANCH-A";
  const targets = { months: { "2026-11": 18000 }, financialYears: {} };
  const profile = { role: "restaurant_admin", allowedStoreIds: ["BRANCH-A"] };
  const first = device(rows, profile);
  first.raw.setItem(key, JSON.stringify(targets));
  await first.ready();
  await first.syncLocalStateToCloud();

  const second = device(rows, profile);
  await second.ready();
  assert.deepEqual(JSON.parse(second.raw.getItem(key)), targets);
  const other = device(rows, { role: "restaurant_admin", allowedStoreIds: ["BRANCH-B"] });
  await other.ready();
  assert.equal(other.raw.getItem(key), null);
});

test("legacy customer migration stays scoped to the signed-in branch", async () => {
  const rows = new Map(["customer-master", "customer-credit-settlements"].map((prefix) => {
    const key = `vestora-${prefix}-BRANCH-B`;
    return [key, { state_key: key, state_value: [{ id: "other-branch-record" }], updated_at: "r1" }];
  }));
  const a = device(rows, { role: "restaurant_admin", allowedStoreIds: ["BRANCH-A"] });
  await a.ready();
  for (const key of rows.keys()) assert.equal(a.raw.getItem(key), null);
  assert.equal(a.requests.filter((r) => r.method === "PUT").length, 0);
});
test("the real adapter saves omitted-effect writes, refreshes an open device and confirms cloud acknowledgement", async () => {
  const rows = new Map(), a = device(rows), b = device(rows);
  await a.ready(); await b.ready();
  let notifications = 0; b.subscribeBusinessState(() => notifications++);
  const key = "vestora-menu-items-A";
  a.businessStorage.setItem(key, JSON.stringify([{ id: "rice", price: 100 }]));
  assert.equal(a.getCloudSyncStatus().state, "saving");
  await a.syncLocalStateToCloud(); await b.syncLocalStateToCloud();
  assert.equal(JSON.parse(b.raw.getItem(key))[0].id, "rice");
  assert.ok(notifications > 0);
  assert.equal(a.getCloudSyncStatus().state, "synced");
  assert.ok(b.events.some((event) => event.detail?.key === key));
  assert.ok([...a.requests, ...b.requests].every(({ url }) => url.startsWith("https://api.test/api/cloud/")));
});

test("gateway error messages are retained instead of hidden by a generic API error", async () => {
  const a = device(new Map());
  a.context.fetch = async () => Response.json({ message: "Invalid JWT" }, { status: 401 });
  await assert.rejects(a.cloudProfile(), /Invalid JWT \[profile: 401\]/);
});

test("retired stock does not block startup or unrelated saves on the real adapter", async () => {
  const key = "vestora-food-stock-A";
  const rows = new Map([[key, { state_key: key, state_value: [], updated_at: null, read_only: true, read_only_reason: "production_ledger" }]]);
  const a = device(rows);
  a.raw.setItem(key, JSON.stringify([{ id: "old-stock", available: 200 }]));
  await a.ready();
  assert.equal(a.getCloudSyncStatus().state, "synced");
  assert.equal(a.requests.filter((r) => r.method === "PUT").length, 0);
  assert.deepEqual(JSON.parse(a.raw.getItem(key)), []);
  a.businessStorage.setItem("vestora-menu-items-A", JSON.stringify([{ id: "rice", price: 100 }]));
  await a.syncLocalStateToCloud();
  assert.equal(rows.get("vestora-menu-items-A").state_value[0].price, 100);
  assert.equal(a.getCloudSyncStatus().state, "synced");
  assert.ok(a.raw.getItem(`cloud-sync:https://api.test:verified-user:${key}:read-only-recovery`));
});

test("a transient startup failure is visible and clears after a successful retry", () => {
  const a = device(new Map());
  a.reportCloudStartupFailure(new Error("temporary network failure"));
  assert.equal(a.getCloudSyncStatus().state, "error");
  assert.match(a.getCloudSyncStatus().message, /temporary network failure.*Retrying automatically/i);
  a.clearCloudStartupFailure();
  assert.notEqual(a.getCloudSyncStatus().state, "error");
});

test("login rejects an HTML fallback without storing an invalid session", async () => {
  const a = device(new Map());
  a.raw.removeItem("uvpro-aws-session");
  a.context.fetch = async () => new Response("<!doctype html><title>UVPRO</title>", { headers: { "Content-Type": "text/html" } });
  const result = await a.cloudClient.auth.signInWithPassword({ email: "test@example.test", password: "test-only" });
  assert.match(result.error.message, /login API is unavailable/);
  assert.equal(a.raw.getItem("uvpro-aws-session"), null);
});

test("login handles a malformed JSON server error without throwing", async () => {
  const a = device(new Map());
  a.raw.removeItem("uvpro-aws-session");
  a.context.fetch = async () => new Response("invalid-json", { status: 502, headers: { "Content-Type": "application/json" } });
  const result = await a.cloudClient.auth.signInWithPassword({ email: "test@example.test", password: "test-only" });
  assert.equal(result.error.message, "Sign-in failed");
  assert.equal(a.raw.getItem("uvpro-aws-session"), null);
});

test("valid login stores the session and notifies the profile-loading listener", async () => {
  const a = device(new Map());
  a.raw.removeItem("uvpro-aws-session");
  const user = { id: "test-user", email: "test@example.test" };
  a.context.fetch = async () => Response.json({ access: "test-access", refresh: "test-refresh", user });
  let event;
  a.cloudClient.auth.onAuthStateChange((name, session) => { event = { name, session }; });
  const result = await a.cloudClient.auth.signInWithPassword({ email: user.email, password: "test-only" });
  assert.equal(result.error, null);
  assert.equal(event.name, "SIGNED_IN");
  assert.equal(event.session.user.id, user.id);
  assert.equal(JSON.parse(a.raw.getItem("uvpro-aws-session")).access_token, "test-access");
});

test("a stalled auth lock fails with a retryable message", async () => {
  const a = device(new Map());
  a.context.setTimeout = (callback) => setTimeout(callback, 5);
  vm.runInNewContext("cloudClient.auth.getSession = () => new Promise(() => {})", a.context);
  await assert.rejects(a.cloudProfile(), /Sign-in verification timed out/);
});

test("network timeout preserves browser records and exposes a clear error", async () => {
  const a = device(new Map());
  a.raw.setItem("vestora-inventory-A", '[{"id":"rice","stock":10}]');
  a.context.fetch = async () => { const error = new Error("timeout"); error.name = "TimeoutError"; throw error; };
  await assert.rejects(a.cloudProfile(), /store server did not respond in time/);
  assert.equal(a.raw.getItem("vestora-inventory-A"), '[{"id":"rice","stock":10}]');
});

test("failed cache configuration does not leave a half-configured session on retry", async () => {
  const a = device(new Map(), { role: "cashier", storeId: "A", allowedStoreIds: ["A"] });
  a.raw.setItem("vestora-stores", "invalid-json");
  await assert.rejects(a.cloudProfile(), /saved record.*cannot be read/);
  assert.equal(a.raw.getItem("vestora-stores"), "invalid-json");
  // Simulate a support-assisted repair; the application must not destroy it.
  a.raw.setItem("vestora-stores", '[]');
  await a.ready();
  a.businessStorage.setItem("vestora-inventory-A", '[{"id":"rice"}]');
  await a.syncLocalStateToCloud();
  assert.equal(a.getCloudSyncStatus().state, "synced");
});
test("startup effects cannot overwrite a cloud record before authenticated hydration", async () => {
  const key = "vestora-recipes-A", rows = new Map([[key, { state_key: key, state_value: [{ id: "real" }], updated_at: "1" }]]);
  const a = device(rows);
  a.businessStorage.setItem(key, "[]");
  assert.equal(a.raw.getItem(key), null);
  await a.ready();
  assert.equal(JSON.parse(a.raw.getItem(key))[0].id, "real");
});
test("an explicit user mutation can be preserved locally before hydration", async () => {
  const rows = new Map(), a = device(rows);
  const key = "vestora-inventory-A";
  a.businessStorage.setItem(key, JSON.stringify([{ id: "new-product", stock: 0 }]), { preserveWhileLoading: true });
  assert.equal(JSON.parse(a.raw.getItem(key))[0].id, "new-product");
  await a.ready();
  assert.equal(rows.get(key).state_value[0].id, "new-product");
});
test("purchase drafts can be preserved locally while authenticated hydration is pending", async () => {
  const rows = new Map(), a = device(rows);
  const key = "vestora-purchase-drafts-A";
  a.businessStorage.setItem(key, JSON.stringify([{ id: "draft-1", status: "Draft" }]));
  assert.equal(JSON.parse(a.raw.getItem(key))[0].id, "draft-1");
  assert.notEqual(a.getCloudSyncStatus().state, "saving");
  await a.ready();
  assert.equal(rows.get(key).state_value[0].id, "draft-1");
});
test("login cache filtering excludes other stores and never uploads printer or session state", async () => {
  const rows = new Map(), a = device(rows, { role: "cashier", allowedStoreIds: ["A"], storeId: "A" });
  a.raw.setItem("vestora-sales-ledger", JSON.stringify([{ id: 1, storeId: "A" }, { id: 2, storeId: "B" }]));
  a.raw.setItem("vestora-finance-expenses-B", JSON.stringify([{ id: "private" }]));
  a.raw.setItem("vestora-current-user", JSON.stringify({ token: "private" }));
  a.raw.setItem("vestora-kot-printer", JSON.stringify({ name: "Local printer" }));
  await a.ready(); await a.syncLocalStateToCloud();
  assert.deepEqual(JSON.parse(a.raw.getItem("vestora-sales-ledger")).map((row) => row.storeId), ["A"]);
  assert.ok(!rows.has("vestora-finance-expenses-B"));
  assert.ok(!rows.has("vestora-current-user"));
  assert.ok(!rows.has("vestora-kot-printer"));
});

test("a refreshed profile replaces the cached store assignment", async () => {
  const profile = { role: "cashier", allowedStoreIds: ["A"], storeId: "A" };
  const rows = new Map(), a = device(rows, profile);
  await a.ready();
  profile.allowedStoreIds = ["B"];
  profile.storeId = "B";
  await a.cloudProfile();
  a.context.window.vestoraCloudStateReady = true;
  a.businessStorage.setItem("vestora-inventory-B", '[{"id":"rice"}]');
  await a.syncLocalStateToCloud();
  assert.equal(rows.get("vestora-inventory-B").state_value[0].id, "rice");
});

test("retry refreshes a changed store assignment after a 403", async () => {
  const profile = { role: "cashier", allowedStoreIds: ["A"], storeId: "A" };
  const rows = new Map(), a = device(rows, profile);
  await a.ready();
  const fetch = a.context.fetch;
  profile.allowedStoreIds = ["B"];
  profile.storeId = "B";
  a.context.fetch = async (url, options = {}) => {
    if (String(url).includes("/api/cloud/state/")) {
      const key = options.method === "PUT" ? JSON.parse(options.body).key : new URL(url).searchParams.get("key");
      if (key?.endsWith("-A")) return Response.json({ error: "Store access denied" }, { status: 403 });
    }
    return fetch(url, options);
  };
  a.context.window.vestoraCloudStateReady = true;
  a.businessStorage.setItem("vestora-inventory-A", '[{"id":"retained"}]');
  await a.syncLocalStateToCloud();
  assert.equal(a.getCloudSyncStatus().state, "synced");
  assert.equal(a.raw.getItem("vestora-inventory-A"), '[{"id":"retained"}]');
});

test("a genuine 403 explains the assignment problem instead of exposing an API state code", async () => {
  const profile = { role: "cashier", allowedStoreIds: ["A"], storeId: "A" };
  const a = device(new Map(), profile);
  await a.ready();
  const fetch = a.context.fetch;
  a.context.fetch = async (url, options = {}) => String(url).includes("/api/cloud/state/")
    ? Response.json({ error: "Store access denied" }, { status: 403 })
    : fetch(url, options);
  a.context.window.vestoraCloudStateReady = true;
  a.businessStorage.setItem("vestora-inventory-A", '[{"id":"retained"}]');
  await assert.rejects(a.syncLocalStateToCloud(), /Store access denied/);
  assert.match(a.getCloudSyncStatus().message, /store assignment no longer permits/i);
  assert.doesNotMatch(a.getCloudSyncStatus().message, /\[state: 403\]/);
});

test("a draft approval rejection shows the server reason instead of a store assignment warning", async () => {
  const key = "vestora-pos-drafts-A";
  const a = device(new Map(), { role: "cashier", allowedStoreIds: ["A"], storeId: "A" });
  await a.ready();
  const fetch = a.context.fetch;
  a.context.fetch = async (url, options = {}) => String(url).includes("/api/cloud/state/") && options.method === "PUT"
    ? Response.json({ detail: "WhatsApp approval missing, expired, already used, or for a different bill change. Request a new code." }, { status: 403 })
    : fetch(url, options);
  a.context.window.vestoraCloudStateReady = true;
  a.businessStorage.setItem(key, JSON.stringify({ cashier: { active: { items: [] } } }));
  await assert.rejects(a.syncLocalStateToCloud(), /WhatsApp approval missing/);
  assert.match(a.getCloudSyncStatus().message, /WhatsApp approval missing/);
  assert.doesNotMatch(a.getCloudSyncStatus().message, /store assignment no longer permits/i);
  assert.ok(a.raw.getItem(`cloud-sync:https://api.test:verified-user:${key}:pending`));
});

test("a fresh approval saves a void despite an older rejected draft upload", async () => {
  const key = "vestora-pos-drafts-A";
  const bill = { orderNumber: "ORD-1", orderCreatedAt: "2026-11-27T00:00:00.000Z",
    items: [{ lineId: "one", qty: 1 }, { lineId: "two", qty: 1 }] };
  const rows = new Map([[key, { state_key: key, state_value: { cashier: { active: bill, held: [] } }, updated_at: "r1" }]]);
  const a = device(rows);
  await a.ready();
  const originalFetch = a.context.fetch;
  a.context.fetch = async (url, options = {}) => {
    if (options.method === "PUT" && JSON.parse(options.body).key === key
        && !JSON.parse(options.body).approvalTokens?.pos_item_delete
        && JSON.parse(options.body).value.cashier.active.items.length < rows.get(key).state_value.cashier.active.items.length)
      return Response.json({ detail: "WhatsApp approval required for this bill change." }, { status: 403 });
    return originalFetch(url, options);
  };
  const reduced = { ...bill, items: bill.items.slice(0, 1) };
  const held = { ...bill, orderNumber: "ORD-HELD", items: [bill.items[1]] };
  a.businessStorage.setItem(key, JSON.stringify({ cashier: { active: reduced, held: [held] } }));
  await assert.rejects(a.syncLocalStateToCloud(), /WhatsApp approval required/);
  await a.saveActivePosDraft(key, "cashier", reduced, "fresh-code-token");
  await a.syncLocalStateToCloud();
  assert.equal(rows.get(key).state_value.cashier.active.items.length, 1);
  assert.equal(rows.get(key).state_value.cashier.held[0].orderNumber, "ORD-HELD");
  assert.equal(JSON.parse(a.raw.getItem(`cloud-sync:https://api.test:verified-user:${key}:pending`)), null);
  assert.equal(a.getCloudSyncStatus().state, "synced");
});

test("restoring a rejected draft keeps a recovery copy and loads the server bill", async () => {
  const key = "vestora-pos-drafts-A";
  const bill = { orderNumber: "ORD-2", orderCreatedAt: "2026-11-27T00:00:00.000Z",
    items: [{ lineId: "one", qty: 1 }, { lineId: "two", qty: 1 }] };
  const rows = new Map([[key, { state_key: key, state_value: { cashier: { active: bill } }, updated_at: "r1" }]]);
  const a = device(rows);
  await a.ready();
  const originalFetch = a.context.fetch;
  a.context.fetch = async (url, options = {}) => options.method === "PUT" && JSON.parse(options.body).key === key
    ? Response.json({ detail: "WhatsApp approval missing for this bill change." }, { status: 403 })
    : originalFetch(url, options);
  a.businessStorage.setItem(key, JSON.stringify({ cashier: { active: { ...bill, items: [] } } }));
  await assert.rejects(a.syncLocalStateToCloud(), /WhatsApp approval missing/);
  assert.equal(await a.restoreRejectedPosDrafts(), 1);
  const prefix = `cloud-sync:https://api.test:verified-user:${key}`;
  const backup = JSON.parse(a.raw.getItem(`${prefix}:approval-recovery`));
  assert.equal(backup[0].local.cashier.active.items.length, 0);
  assert.ok(backup[0].pending);
  assert.equal(JSON.parse(a.raw.getItem(key)).cashier.active.items.length, 2);
  assert.equal(JSON.parse(a.raw.getItem(`${prefix}:pending`)), null);
  assert.equal(a.getCloudSyncStatus().state, "synced");
  assert.ok(a.events.some((event) => event.type === "vestora-pos-draft-restored" && event.detail.key === key));
});

test("turning off bill OTP retries a draft after the older sync attempt finishes", async () => {
  const policyKey = "vestora-security-controls-A", draftKey = "vestora-pos-drafts-A";
  const controls = { trainingMode: { requireOtp: true, recipientPhone: "" },
    posItemDelete: { requireOtp: true, recipientPhone: "+919249536161" },
    grnDelete: { requireOtp: false, recipientPhone: "" } };
  const bill = { id: "bill-1", items: [{ lineId: "line-1", qty: 1 }, { lineId: "line-2", qty: 1 }] };
  const rows = new Map([
    [policyKey, { state_key: policyKey, state_value: controls, updated_at: "r1" }],
    [draftKey, { state_key: draftKey, state_value: { cashier: { active: bill } }, updated_at: "r2" }],
  ]);
  const a = device(rows);
  await a.ready();
  const originalFetch = a.context.fetch;
  let release, signalStarted;
  const held = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { signalStarted = resolve; });
  let heldOnce = false;
  a.context.fetch = async (url, options = {}) => {
    if (options.method === "PUT" && JSON.parse(options.body).key === draftKey
        && rows.get(policyKey).state_value.posItemDelete.requireOtp) {
      if (!heldOnce) { heldOnce = true; signalStarted(); await held; }
      return Response.json({ detail: "WhatsApp approval missing, expired, already used, or for a different bill change." }, { status: 403 });
    }
    return originalFetch(url, options);
  };
  a.businessStorage.setItem(draftKey, JSON.stringify({ cashier: { active: { ...bill, items: bill.items.slice(0, 1) } } }));
  const staleSync = a.syncLocalStateToCloud().catch(() => {});
  await started;
  await a.saveOtpAccessControls("A", { posItemDelete: { requireOtp: false, recipientPhone: "+919249536161" } });
  const recovered = a.retryCloudSyncAfterPolicyChange();
  release();
  await Promise.all([staleSync, recovered]);
  assert.equal(rows.get(draftKey).state_value.cashier.active.items.length, 1);
  assert.equal(a.getCloudSyncStatus().state, "synced");
});

test("OTP switch changes appear locally only after the server accepts them", async () => {
  const key = "vestora-security-controls-A";
  const initial = { trainingMode: { requireOtp: true, recipientPhone: "" },
    posItemDelete: { requireOtp: true, recipientPhone: "+919249536161" },
    grnDelete: { requireOtp: false, recipientPhone: "" } };
  const rows = new Map([[key, { state_key: key, state_value: initial, updated_at: "r1" }]]);
  const a = device(rows, { role: "super_admin", isSuperuser: true });
  await a.ready();
  const disabled = { posItemDelete: { requireOtp: false, recipientPhone: "+919249536161" } };
  const originalFetch = a.context.fetch;
  a.context.fetch = async (url, options = {}) => String(url).includes("/api/cloud/state/") && options.method === "PUT"
    ? Response.json({ error: "Administrator permission required to change OTP controls" }, { status: 403 })
    : originalFetch(url, options);
  await assert.rejects(a.saveOtpAccessControls("A", disabled), /Administrator permission required/);
  assert.equal(JSON.parse(a.raw.getItem(key)).posItemDelete.requireOtp, true);
  a.context.fetch = originalFetch;
  await a.saveOtpAccessControls("A", disabled);
  assert.equal(rows.get(key).state_value.posItemDelete.requireOtp, false);
  assert.equal(JSON.parse(a.raw.getItem(key)).posItemDelete.requireOtp, false);
  assert.equal(rows.get(key).state_value.trainingMode.requireOtp, true);
  assert.equal(rows.get(key).state_value.grnDelete.requireOtp, false);
});

test("each OTP switch can be enabled and disabled without changing the others", async () => {
  const key = "vestora-security-controls-A";
  const initial = { trainingMode: { requireOtp: true, recipientPhone: "" },
    posItemDelete: { requireOtp: true, recipientPhone: "+919249536161" },
    grnDelete: { requireOtp: false, recipientPhone: "" } };
  const rows = new Map([[key, { state_key: key, state_value: initial, updated_at: "r1" }]]);
  const a = device(rows);
  await a.ready();
  await a.saveOtpAccessControls("A", { trainingMode: { requireOtp: false, recipientPhone: "" } });
  assert.equal(rows.get(key).state_value.trainingMode.requireOtp, false);
  assert.equal(rows.get(key).state_value.posItemDelete.requireOtp, true);
  await a.saveOtpAccessControls("A", { grnDelete: { requireOtp: true, recipientPhone: "+919249536161" } });
  assert.equal(rows.get(key).state_value.grnDelete.requireOtp, true);
  await a.saveOtpAccessControls("A", { grnDelete: { requireOtp: false, recipientPhone: "+919249536161" } });
  assert.equal(rows.get(key).state_value.grnDelete.requireOtp, false);
  await a.saveOtpAccessControls("A", { trainingMode: { requireOtp: true, recipientPhone: "" } });
  assert.equal(rows.get(key).state_value.trainingMode.requireOtp, true);
  assert.equal(rows.get(key).state_value.posItemDelete.requireOtp, true);
});

test("KDS switch saves for its branch and rolls back when the server rejects it", async () => {
  const key = "vestora-kds-settings-A";
  const rows = new Map([[key, { state_key: key, state_value: { enabled: true }, updated_at: "r1" }]]);
  const a = device(rows);
  await a.ready();
  const originalFetch = a.context.fetch;
  a.context.fetch = async (url, options = {}) => String(url).includes("/api/cloud/state/") && options.method === "PUT"
    ? Response.json({ error: "KDS setting rejected" }, { status: 403 })
    : originalFetch(url, options);
  await assert.rejects(a.saveKdsSettings("A", false), /KDS setting rejected/);
  assert.equal(JSON.parse(a.raw.getItem(key)).enabled, true);
  a.context.fetch = originalFetch;
  await a.saveKdsSettings("A", false);
  assert.equal(rows.get(key).state_value.enabled, false);
  assert.equal(JSON.parse(a.raw.getItem(key)).enabled, false);
  const b = device(rows, { role: "restaurant_admin", allowedStoreIds: ["B"] });
  await b.ready();
  assert.equal(b.raw.getItem(key), null);
});

test("KDS can be disabled on a branch with no previous setting", async () => {
  const rows = new Map();
  const a = device(rows, { role: "restaurant_admin", allowedStoreIds: ["A"] });
  await a.ready();
  await a.saveKdsSettings("A", false);
  assert.equal(rows.get("vestora-kds-settings-A").state_value.enabled, false);
  assert.equal(JSON.parse(a.raw.getItem("vestora-kds-settings-A")).enabled, false);
});


test("direct draft saves acknowledge metadata and an empty active bill without replaying stale state", async () => {
  const key = "vestora-pos-drafts-A";
  const bill = { id: "stable", orderNumber: "ORD-1", orderCreatedAt: "2026-12-08T00:00:00.000Z", items: [{ lineId: "one", qty: 1 }] };
  const rows = new Map([[key, { state_key: key, state_value: { cashier: { active: bill, held: [] } }, updated_at: "r1" }]]);
  const a = device(rows); await a.ready();
  await a.saveActivePosDraft(key, "cashier", { ...bill, customerName: "Updated" });
  assert.equal(JSON.parse(a.raw.getItem(key)).cashier.active.customerName, "Updated");
  await a.saveActivePosDraft(key, "cashier", null);
  await a.syncLocalStateToCloud();
  assert.equal(rows.get(key).state_value.cashier.active, null);
  assert.equal(JSON.parse(a.raw.getItem(key)).cashier.active, null);
});
