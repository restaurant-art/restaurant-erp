import html2canvas from "html2canvas";
import { receiptFontSize } from "./receipt-printing.js";
import { receiptWidthDots, buildRasterReceiptJob, buildRawBtIntent } from "./escpos-raster.js";

const resourceTimeoutMs = 8000;
const maxRasterHeight = 12000;
const maxCapturePixels = 576 * maxRasterHeight;
const maxIntentCharacters = 500000;

function applyStyles(element, styles) {
  for (const [name, value] of Object.entries(styles)) {
    element.style.setProperty(name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`), value, "important");
  }
}

async function withTimeout(promise, message) {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(message)), resourceTimeoutMs); }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function decodeImage(image) {
  if (!image.complete) {
    await new Promise((resolve, reject) => {
      const clear = () => {
        image.removeEventListener("load", loaded);
        image.removeEventListener("error", failed);
      };
      const loaded = () => { clear(); resolve(); };
      const failed = () => { clear(); reject(new Error("The receipt logo could not load. Please try again.")); };
      image.addEventListener("load", loaded, { once: true });
      image.addEventListener("error", failed, { once: true });
      if (image.complete) image.naturalWidth ? loaded() : failed();
    });
  }
  if (!image.naturalWidth || !image.naturalHeight) throw new Error("The receipt logo could not load. Please try again.");
  if (typeof image.decode === "function") await image.decode();
}

async function inlineImage(image, original, documentRef, dots) {
  const source = original.currentSrc || original.getAttribute("src");
  if (!source) throw new Error("The receipt logo has no image source.");
  const url = new URL(source, documentRef.baseURI);
  if (["http:", "https:"].includes(url.protocol) && url.origin !== new URL(documentRef.baseURI).origin) {
    image.crossOrigin = "anonymous";
  }
  image.removeAttribute("srcset");
  image.removeAttribute("sizes");
  image.loading = "eager";
  image.src = url.href;
  await decodeImage(image);

  // html2canvas does not implement object-fit. Give header logos their actual
  // fitted dimensions so wide or tall uploads retain their aspect ratio.
  if (image.closest(".bill-title, .receipt-header")) {
    const box = image.getBoundingClientRect();
    const boxWidth = image.closest(".receipt-header") ? box.width : Math.min(136, image.parentElement.getBoundingClientRect().width);
    const boxHeight = image.closest(".receipt-header") ? box.height : 136;
    const fit = Math.min(boxWidth / image.naturalWidth, boxHeight / image.naturalHeight);
    applyStyles(image, { width: `${image.naturalWidth * fit}px`, height: `${image.naturalHeight * fit}px`, objectFit: "fill" });
  }

  // Embed a verified local copy so html2canvas cannot silently omit a failed
  // second image request. Oversized uploads need no more pixels than the head.
  const scale = Math.min(1, dots / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = documentRef.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.ceil(image.naturalHeight * scale));
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not prepare the receipt logo.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.src = canvas.toDataURL("image/png");
    await decodeImage(image);
  } catch (error) {
    if (error?.name === "SecurityError") throw new Error("The receipt logo does not allow printing. Upload the logo in Bill format and try again.");
    throw error;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function prepareClone(clone, cssWidth, paper) {
  clone.removeAttribute("aria-hidden");
  clone.removeAttribute("hidden");
  for (const element of [clone, ...clone.querySelectorAll("*")]) {
    applyStyles(element, {
      color: "#000", backgroundColor: element === clone ? "#fff" : "transparent", backgroundImage: "none", borderColor: "#000",
      opacity: "1", visibility: "visible", boxShadow: "none", textShadow: "none", filter: "none",
    });
  }
  applyStyles(clone, {
    display: "block", position: "static", left: "auto", top: "auto", right: "auto", bottom: "auto",
    transform: "none", width: `${cssWidth}px`, minWidth: "0", maxWidth: "none", height: "auto",
    minHeight: "0", maxHeight: "none", overflow: "visible", margin: "0", padding: "3mm",
    boxSizing: "border-box", border: "0", borderRadius: "0", fontFamily: "Arial, sans-serif",
    fontSize: clone.classList.contains("receipt-document") ? `${receiptFontSize(clone.dataset.receiptFontSize)}px` : paper === "58mm" ? "10px" : "11px", lineHeight: "1.28", fontVariantNumeric: "tabular-nums",
    pointerEvents: "none",
  });
  clone.querySelectorAll(".bill-items, .scrollable").forEach((element) => applyStyles(element, {
    maxHeight: "none", minHeight: "0", height: "auto", overflow: "visible", paddingRight: "0",
  }));
  clone.querySelectorAll(".bill-title").forEach((element) => applyStyles(element, {
    display: "grid", gridTemplateColumns: "1fr", justifyItems: "center", textAlign: "center",
    gap: "7px", padding: "0 0 7px", border: "0", borderBottom: "1px dashed #000", borderRadius: "0",
  }));
  clone.querySelectorAll(".bill-title img").forEach((element) => applyStyles(element, {
    width: "136px", height: "136px", maxWidth: "100%", objectFit: "contain", margin: "0 auto",
  }));
  clone.querySelectorAll(".bill-title > div").forEach((element) => applyStyles(element, { gap: "1px", minWidth: "0" }));
  clone.querySelectorAll(".bill-title strong, .bill-order-details strong").forEach((element) => applyStyles(element, {
    whiteSpace: "normal", overflow: "visible", textOverflow: "clip", overflowWrap: "anywhere",
  }));
  clone.querySelectorAll(".bill-type-row").forEach((element) => applyStyles(element, {
    margin: "7px 0 4px", padding: "5px 0", border: "0", borderBottom: "1px dotted #000", borderRadius: "0",
  }));
  clone.querySelectorAll(".bill-order-details").forEach((element) => applyStyles(element, {
    display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "4px", padding: "5px 0",
  }));
  clone.querySelectorAll(".bill-line").forEach((element) => applyStyles(element, { minHeight: "0", padding: "6px 0" }));
  clone.querySelectorAll(".bill-line > span").forEach((element) => applyStyles(element, { minWidth: "0", overflowWrap: "anywhere" }));
  clone.querySelectorAll(".bill-line > strong, .totals strong").forEach((element) => applyStyles(element, { flexShrink: "0", whiteSpace: "nowrap" }));
  clone.querySelectorAll(".totals").forEach((element) => applyStyles(element, { gap: "4px", paddingTop: "8px" }));
  clone.querySelectorAll(".totals b").forEach((element) => applyStyles(element, {
    marginTop: "2px", paddingTop: "6px", borderTop: "1px solid #000", fontSize: "1.18em",
  }));
  clone.querySelectorAll(".bill-tear-line").forEach((element) => element.remove());
}

export async function prepareRasterReceipt({ selector, paper = "80mm", copies = 1, autoCut = true, documentRef = document, maxEncodedCharacters = Infinity } = {}) {
  if (!documentRef?.body) throw new Error("Receipt printing is not available in this browser.");
  const original = typeof selector === "string" && selector ? documentRef.querySelector(selector) : null;
  if (!original) throw new Error("The bill is not ready to print.");
  const paperSize = paper === "58mm" ? "58mm" : "80mm";
  const dots = receiptWidthDots(paperSize);
  const cssWidth = (paperSize === "58mm" ? 48 : 72) * 96 / 25.4;
  const captureScale = dots / cssWidth;
  const copyCount = Math.max(1, Math.min(5, Math.floor(Number(copies) || 1)));
  const mount = documentRef.createElement("div");
  mount.setAttribute("aria-hidden", "true");
  applyStyles(mount, { position: "fixed", left: "-10000px", top: "0", width: `${cssWidth}px`, overflow: "visible", pointerEvents: "none" });
  const clone = original.cloneNode(true);
  prepareClone(clone, cssWidth, paperSize);
  mount.appendChild(clone);
  documentRef.body.appendChild(mount);
  let canvas;
  let captureFrame;
  try {
    const originals = original.querySelectorAll("img");
    await withTimeout(Promise.all([
      documentRef.fonts?.ready || Promise.resolve(),
      ...Array.from(clone.querySelectorAll("img"), (image, index) => inlineImage(image, originals[index], documentRef, dots)),
    ]), "The receipt fonts or logo took too long to load. Please try again.");

    const bounds = clone.getBoundingClientRect();
    const height = Math.ceil(Math.max(bounds.height, clone.scrollHeight) * captureScale);
    const estimatedBytes = (Math.ceil(dots / 8) * height + 128) * copyCount;
    // Reject before allocating a large canvas, including jobs whose repeated
    // copies cannot fit the Android handoff's conservative payload budget.
    if (!Number.isFinite(height) || height < 1) throw new Error("The receipt is empty or could not be measured.");
    if (height > maxRasterHeight || dots * height > maxCapturePixels || Math.ceil(estimatedBytes / 3) * 4 + 512 > maxEncodedCharacters) {
      throw new Error("This receipt is too long for direct printing. Try fewer copies or use the system print dialog.");
    }
    canvas = documentRef.createElement("canvas");
    canvas.width = dots;
    canvas.height = height;
    await html2canvas(clone, {
      canvas, backgroundColor: "#fff", scale: captureScale, width: cssWidth,
      height: height / captureScale, useCORS: true, allowTaint: false,
      imageTimeout: resourceTimeoutMs, logging: false, removeContainer: true,
      onclone: (clonedDocument) => { captureFrame = clonedDocument.defaultView?.frameElement; },
    });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not prepare the receipt.");
    return buildRasterReceiptJob(context.getImageData(0, 0, dots, height), { paper: paperSize, copies: copyCount, autoCut });
  } finally {
    captureFrame?.remove();
    mount.remove();
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}

export async function prepareRawBtReceipt(options) {
  return buildRawBtIntent(await prepareRasterReceipt({ ...options, maxEncodedCharacters: maxIntentCharacters }));
}
