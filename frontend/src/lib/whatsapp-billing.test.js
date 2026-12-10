import { test } from "node:test";
import assert from "node:assert/strict";
import { billingMobile, embeddedSignupEvent, launchMetaSignup, receiptChoiceForCustomer, validBillingMobile, wantsWhatsAppReceipt } from "./whatsapp-billing.js";

test("preserves country codes and never turns an overlong number into a valid shorter number", () => {
  assert.equal(billingMobile("+44 7700 900123"), "+447700900123");
  assert.equal(billingMobile("98765 43210"), "9876543210");
  assert.equal(validBillingMobile(billingMobile("919876543210")), false);
  assert.equal(validBillingMobile(billingMobile("+4477009001234567")), false);
  assert.equal(validBillingMobile(billingMobile("+1 (415) 555-2671")), true);
});

test("attaching or changing a customer leaves WhatsApp off until explicitly selected", () => {
  const mobile = "7510322280";
  const requested = receiptChoiceForCustomer({ mobile });
  assert.equal(requested, false);
  assert.equal(wantsWhatsAppReceipt({ mobile, requested }), false);
  assert.equal(receiptChoiceForCustomer({ previousMobile: mobile, mobile, requested: true }), true);
  assert.equal(receiptChoiceForCustomer({ previousMobile: mobile, mobile: "9249536161", requested: true }), false);
  assert.equal(receiptChoiceForCustomer({ previousMobile: mobile, mobile, requested: false }), false);
  assert.equal(receiptChoiceForCustomer({ previousMobile: "+917510322280", mobile, requested: false }), false);
  assert.equal(receiptChoiceForCustomer({ previousMobile: mobile, mobile: "9249536161", requested: false }), false);
});

test("missing or invalid numbers, training, and unconfigured cloud never request a message", () => {
  for (const context of [{ mobile: "" }, { mobile: "751" }, { mobile: "75103222800" },
    { mobile: "7510322280", training: true }, { mobile: "7510322280", configured: false }]) {
    assert.equal(receiptChoiceForCustomer({ ...context, requested: true }), false);
    assert.equal(wantsWhatsAppReceipt({ ...context, requested: true }), false);
  }
  assert.equal(wantsWhatsAppReceipt({ mobile: "7510322280", requested: false }), false);
  assert.equal(wantsWhatsAppReceipt({ mobile: "+12025550123", requested: true }), true);
});

test("accepts embedded signup messages only from the Meta SDK origins", () => {
  const data = { type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "123", phone_number_id: "456" } };
  assert.equal(embeddedSignupEvent({ origin: "https://www.facebook.com.example.test", data }), null);
  assert.equal(embeddedSignupEvent({ origin: "https://www.facebook.com", data: "bad JSON" }), null);
  assert.deepEqual(embeddedSignupEvent({ origin: "https://web.facebook.com", data: JSON.stringify(data) }), data);
});

test("requires both Meta authorization and the selected store sender", async () => {
  const fakeWindow = new EventTarget();
  fakeWindow.setTimeout = setTimeout;
  fakeWindow.clearTimeout = clearTimeout;
  globalThis.window = fakeWindow;
  const finish = () => fakeWindow.dispatchEvent(new MessageEvent("message", {
    origin: "https://www.facebook.com",
    data: { type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "123", phone_number_id: "456" } },
  }));
  try {
    const result = launchMetaSignup({ login(callback, params) {
      assert.equal(params.response_type, "code");
      assert.equal(params.extras.featureType, "whatsapp_business_app_onboarding");
      assert.equal(params.extras.sessionInfoVersion, "3");
      assert.equal(params.extras.version, "v4");
      callback({ authResponse: { code: "test-code" } });
      finish();
    } }, "789");
    assert.deepEqual(await result, { code: "test-code", wabaId: "123", phoneId: "456", businessId: undefined, signupEvent: "FINISH" });
  } finally {
    delete globalThis.window;
  }
});


async function sdkFixture() {
  const { loadMetaSdk } = await import(`./whatsapp-billing.js?fixture=${Math.random()}`);
  const scripts = [];
  const timers = new Map();
  let timerId = 0;
  const fakeWindow = {
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  };
  globalThis.window = fakeWindow;
  globalThis.document = {
    createElement() { return {}; },
    head: { appendChild(script) { scripts.push(script); } },
  };
  return {
    loadMetaSdk, scripts, timers, window: fakeWindow,
    ready(sdk) { fakeWindow.FB = sdk; fakeWindow.fbAsyncInit?.(); },
    cleanup() { delete globalThis.window; delete globalThis.document; },
  };
}

test("waits for Meta's real SDK rather than keeping its temporary loader object", async () => {
  const fixture = await sdkFixture();
  let initialized = 0;
  let opened = 0;
  try {
    const loading = fixture.loadMetaSdk({ appId: "123", graphVersion: "v23.0" });
    let resolved = false;
    void loading.then(() => { resolved = true; });
    fixture.window.FB = { __buffer: { calls: [] }, init() {}, login() { throw new Error("Stale loader used"); } };
    fixture.scripts[0].onload();
    await Promise.resolve();
    await Promise.resolve();
    const resolvedBeforeReady = resolved;
    const realSdk = {
      init(options) { assert.equal(options.appId, "123"); initialized++; },
      login() { opened++; },
    };
    fixture.ready(realSdk);
    const sdk = await loading;
    assert.equal(resolvedBeforeReady, false);
    assert.equal(sdk, realSdk);
    sdk.login();
    assert.equal(initialized, 1);
    assert.equal(opened, 1);
    assert.equal(fixture.timers.size, 0);
  } finally { fixture.cleanup(); }
});

test("waits for an already loading SDK without injecting a second script", async () => {
  const fixture = await sdkFixture();
  let previousCallbackCalls = 0;
  try {
    fixture.window.FB = { __buffer: {}, init() {} };
    fixture.window.fbAsyncInit = () => { previousCallbackCalls++; };
    const loading = fixture.loadMetaSdk({ appId: "123", graphVersion: "v23.0" });
    const realSdk = { init() {}, login() {} };
    fixture.ready(realSdk);
    assert.equal(await loading, realSdk);
    assert.equal(fixture.scripts.length, 0);
    assert.equal(previousCallbackCalls, 1);
  } finally { fixture.cleanup(); }
});

test("allows another SDK load after a network failure", async () => {
  const fixture = await sdkFixture();
  try {
    const failed = fixture.loadMetaSdk({ appId: "123", graphVersion: "v23.0" });
    fixture.scripts[0].onerror();
    await assert.rejects(failed, /Could not load Meta sign-in/);
    const retried = fixture.loadMetaSdk({ appId: "123", graphVersion: "v23.0" });
    const realSdk = { init() {}, login() {} };
    fixture.ready(realSdk);
    fixture.scripts[1].onload();
    assert.equal(await retried, realSdk);
    assert.equal(fixture.timers.size, 0);
  } finally { fixture.cleanup(); }
});

test("reports an SDK initialization timeout instead of leaving Connect waiting", async () => {
  const fixture = await sdkFixture();
  try {
    const loading = fixture.loadMetaSdk({ appId: "123", graphVersion: "v23.0" });
    const timeout = [...fixture.timers.values()][0];
    assert.equal(typeof timeout, "function");
    timeout();
    await assert.rejects(loading, /Meta sign-in took too long to load/);
    assert.equal(fixture.timers.size, 0);
  } finally { fixture.cleanup(); }
});

test("reuses a ready SDK without loading another script", async () => {
  const fixture = await sdkFixture();
  try {
    const realSdk = { init() {}, login() {} };
    fixture.window.FB = realSdk;
    assert.equal(await fixture.loadMetaSdk({ appId: "123", graphVersion: "v23.0" }), realSdk);
    assert.equal(fixture.scripts.length, 0);
  } finally { fixture.cleanup(); }
});


test("accepts the existing Business app coexistence completion event", async () => {
  const fakeWindow = new EventTarget();
  fakeWindow.setTimeout = setTimeout;
  fakeWindow.clearTimeout = clearTimeout;
  globalThis.window = fakeWindow;
  try {
    const result = launchMetaSignup({ login(callback, params) {
      assert.equal(params.extras.featureType, "whatsapp_business_app_onboarding");
      fakeWindow.dispatchEvent(new MessageEvent("message", {
        origin: "https://www.facebook.com",
        data: { type: "WA_EMBEDDED_SIGNUP", event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
          data: { waba_id: "123", phone_number_id: "456", business_id: "789" } },
      }));
      callback({ authResponse: { code: "coexistence-code" } });
    } }, "existing-config");
    assert.deepEqual(await result, { code: "coexistence-code", wabaId: "123", phoneId: "456", businessId: "789", signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" });
  } finally { delete globalThis.window; }
});

test("an explicit disabled coexistence gate launches ordinary Cloud API signup without the Business app feature", async () => {
  for (const businessAppEnabled of [false, true]) {
    const fakeWindow = new EventTarget();
    fakeWindow.setTimeout = setTimeout;
    fakeWindow.clearTimeout = clearTimeout;
    globalThis.window = fakeWindow;
    try {
      const result = launchMetaSignup({ login(callback, params) {
        assert.equal(params.extras.featureType, businessAppEnabled ? "whatsapp_business_app_onboarding" : undefined);
        assert.equal(params.extras.version, "v4");
        assert.equal(params.extras.sessionInfoVersion, "3");
        assert.equal(params.config_id, "same-existing-config");
        assert.equal(params.response_type, "code");
        callback({ authResponse: { code: "test-code" } });
        fakeWindow.dispatchEvent(new MessageEvent("message", {
          origin: "https://www.facebook.com",
          data: { type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "123", phone_number_id: "456" } },
        }));
      } }, "same-existing-config", undefined, { businessAppEnabled });
      assert.equal((await result).signupEvent, "FINISH");
    } finally { delete globalThis.window; }
  }
});
