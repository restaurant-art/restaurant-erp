const labels = {
  trainingMode: "POS training mode",
  posItemDelete: "Void bill items",
  grnDelete: "Delete a GRN",
};

export function validateOtpAccessControls(controls) {
  for (const [key, title] of Object.entries(labels)) {
    const setting = controls?.[key] || {};
    const phone = String(setting.recipientPhone || "").trim();
    // Training can use the cashier's staff mobile when no override is set.
    if (setting.requireOtp && key !== "trainingMode" && !phone) {
      return `Enter the WhatsApp recipient number for ${title}.`;
    }
    if (phone && !/^\+?[0-9 ()-]{10,20}$/.test(phone)) {
      return `Enter a valid WhatsApp number for ${title}, including country code.`;
    }
  }
  return "";
}
