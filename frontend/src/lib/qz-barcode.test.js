import assert from "node:assert/strict";
import test from "node:test";
import { printBarcodePdf } from "./qz-barcode.js";

const settings = { paper: "thermal", orientation: "portrait", width: 38, height: 25,
  thermal_columns: 2, gap_x: 2, gap_y: 2, margin: 0, offset_x: 0, offset_y: 0 };

test("QZ receives one exact-size PDF job for the two-across sticker roll", async () => {
  const calls = [];
  const qz = {
    configs: { create: (name, options) => { calls.push({ name, options }); return { name, options }; } },
    print: async (config, data) => { calls.push({ config, data }); },
  };
  await printBarcodePdf({ qz, connect: async () => ["Label Printer"], printerName: "Label Printer",
    settings, pdf: Uint8Array.from([37, 80, 68, 70]) });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, "Label Printer");
  assert.deepEqual(calls[0].options.size, { width: 80, height: 27 });
  assert.equal(calls[0].options.units, "mm");
  assert.equal(calls[0].options.orientation, "portrait");
  assert.equal(calls[0].options.margins, 0);
  assert.equal(calls[0].options.scaleContent, false);
  assert.deepEqual(calls[1].data, [{ type: "pixel", format: "pdf", flavor: "base64", data: "JVBERg==" }]);
});

test("QZ rejects an unavailable selected printer before sending a job", async () => {
  let sent = false;
  await assert.rejects(printBarcodePdf({
    qz: { print: async () => { sent = true; } }, connect: async () => ["Other Printer"],
    printerName: "Label Printer", settings, pdf: new Uint8Array(),
  }), /not available in QZ Tray/);
  assert.equal(sent, false);
});

test("A4 shelf sheets cannot be sent to the TSC label-roll printer", async () => {
  let sent = false;
  await assert.rejects(printBarcodePdf({
    qz: { print: async () => { sent = true; } }, connect: async () => ["TSC TTP-244 Pro"],
    printerName: "TSC TTP-244 Pro", settings: { ...settings, paper: "a4" }, pdf: new Uint8Array(),
  }), /Choose Thermal label/);
  assert.equal(sent, false);
});

test("QZ retains landscape orientation for A4 sheets", async () => {
  let options;
  const qz = {
    configs: { create: (_name, config) => { options = config; return config; } },
    print: async () => {},
  };
  await printBarcodePdf({ qz, connect: async () => ["Office Printer"], printerName: "Office Printer",
    settings: { ...settings, paper: "a4", orientation: "landscape", columns: 2 }, pdf: new Uint8Array() });
  assert.equal(options.orientation, "landscape");
  assert.deepEqual(options.size, { width: 297, height: 210 });
});
