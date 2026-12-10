import { labelGrid } from "./barcode-print-layout.js";

export async function printBarcodePdf({ qz, connect, printerName, settings, pdf }) {
  if (!printerName?.trim()) throw new Error("Choose a label printer before printing.");
  if (settings.paper === "a4" && /\bTSC\b/i.test(printerName)) {
    throw new Error("This TSC printer uses label rolls. Choose Thermal label and select the size loaded in the printer, or choose an A4 printer.");
  }
  const printers = await connect();
  if (!printers.includes(printerName)) {
    throw new Error(`Printer “${printerName}” is not available in QZ Tray. Refresh the printer list and choose an installed printer.`);
  }
  const grid = labelGrid(settings);
  const chunks = [];
  for (let offset = 0; offset < pdf.length; offset += 32768) {
    chunks.push(String.fromCharCode(...pdf.subarray(offset, offset + 32768)));
  }
  const config = qz.configs.create(printerName, {
    units: "mm", size: { width: grid.pageWidth, height: grid.pageHeight },
    // The PDF page is already 80 mm across the roll. Asking the Windows driver for
    // landscape as well rotates the two-across artwork a second time.
    orientation: settings.paper === "thermal" ? "portrait" : settings.orientation,
    margins: 0, scaleContent: false, copies: 1,
  });
  return qz.print(config, [{ type: "pixel", format: "pdf", flavor: "base64", data: btoa(chunks.join("")) }]);
}
