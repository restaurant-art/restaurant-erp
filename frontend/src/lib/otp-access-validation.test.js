import test from "node:test";
import assert from "node:assert/strict";
import { validateOtpAccessControls } from "./otp-access-validation.js";

test("disabling bill void OTP is allowed with cashier-based training OTP", () => {
  assert.equal(validateOtpAccessControls({
    trainingMode: { requireOtp: true, recipientPhone: "" },
    posItemDelete: { requireOtp: false, recipientPhone: "+919249536161" },
    grnDelete: { requireOtp: false, recipientPhone: "" },
  }), "");
});

test("an enabled bill void still needs its approver number", () => {
  assert.match(validateOtpAccessControls({
    trainingMode: { requireOtp: true, recipientPhone: "" },
    posItemDelete: { requireOtp: true, recipientPhone: "" },
    grnDelete: { requireOtp: false, recipientPhone: "" },
  }), /Void bill items/);
});

test("an optional training override must be a valid number if supplied", () => {
  assert.match(validateOtpAccessControls({
    trainingMode: { requireOtp: true, recipientPhone: "abc" },
    posItemDelete: { requireOtp: false, recipientPhone: "" },
    grnDelete: { requireOtp: false, recipientPhone: "" },
  }), /POS training mode/);
});

test("each switch can be turned off without validating another card", () => {
  for (const key of ["trainingMode", "posItemDelete", "grnDelete"]) {
    assert.equal(validateOtpAccessControls({ [key]: { requireOtp: false, recipientPhone: "" } }), "");
  }
  assert.match(validateOtpAccessControls({ grnDelete: { requireOtp: true, recipientPhone: "" } }), /Delete a GRN/);
  assert.equal(validateOtpAccessControls({ grnDelete: { requireOtp: true, recipientPhone: "+919249536161" } }), "");
});
