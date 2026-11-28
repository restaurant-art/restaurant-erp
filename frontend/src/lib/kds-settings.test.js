import test from "node:test";
import assert from "node:assert/strict";
import { isKdsEnabled } from "./kds-settings.js";

test("KDS defaults to enabled for existing branches", () => {
  assert.equal(isKdsEnabled(undefined), true);
  assert.equal(isKdsEnabled({}), true);
});

test("KDS is paused only after explicitly disabling it", () => {
  assert.equal(isKdsEnabled({ enabled: false }), false);
  assert.equal(isKdsEnabled({ enabled: true }), true);
});
