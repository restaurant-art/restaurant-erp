const MAX_RECEIPT_HEIGHT = 12000;
const RASTER_BAND_HEIGHT = 255;
const MAX_INTENT_LENGTH = 500000;
const INTENT_PREFIX = "intent:base64,";
const INTENT_SUFFIX = "#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;";

export function receiptWidthDots(paper) {
  return paper === "58mm" ? 384 : 576;
}

export function buildRasterReceiptJob(imageData, { paper = "80mm", copies = 1, autoCut = true } = {}) {
  if (!imageData || typeof imageData !== "object") throw new TypeError("Receipt image is required");
  const { width, height, data } = imageData;
  if (!Number.isInteger(width) || width !== receiptWidthDots(paper)) {
    throw new RangeError(`Receipt image must be ${receiptWidthDots(paper)} dots wide for ${paper}`);
  }
  if (!Number.isInteger(height) || height < 1 || height > MAX_RECEIPT_HEIGHT) {
    throw new RangeError(`Receipt height must be between 1 and ${MAX_RECEIPT_HEIGHT} dots`);
  }
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
    throw new TypeError("Receipt image must contain one RGBA byte quadruplet per pixel");
  }
  if (!Number.isInteger(copies) || copies < 1 || copies > 5) {
    throw new RangeError("Receipt copies must be an integer between 1 and 5");
  }
  if (typeof autoCut !== "boolean") throw new TypeError("Auto cut must be true or false");

  const rowBytes = width / 8;
  const bandCount = Math.ceil(height / RASTER_BAND_HEIGHT);
  // ESC @ initializes each copy; ESC a 0 resets any previous alignment.
  // GS v 0 advances each raster band to the beginning of the following line.
  const footer = autoCut ? [0x1b, 0x64, 4, 0x1d, 0x56, 1] : [0x1b, 0x64, 4];
  const singleJob = new Uint8Array(5 + bandCount * 8 + rowBytes * height + footer.length);
  singleJob.set([0x1b, 0x40, 0x1b, 0x61, 0]);
  let offset = 5;

  for (let firstRow = 0; firstRow < height; firstRow += RASTER_BAND_HEIGHT) {
    const bandHeight = Math.min(RASTER_BAND_HEIGHT, height - firstRow);
    singleJob.set([0x1d, 0x76, 0x30, 0, rowBytes & 0xff, rowBytes >> 8, bandHeight, 0], offset);
    offset += 8;
    for (let row = firstRow; row < firstRow + bandHeight; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const pixel = (row * width + column) * 4;
        const alpha = data[pixel + 3];
        const luminance = (299 * data[pixel] + 587 * data[pixel + 1] + 114 * data[pixel + 2]) / 1000;
        // Composite transparency onto white before converting to monochrome.
        if (luminance * alpha / 255 + 255 - alpha < 128) {
          singleJob[offset + (column >> 3)] |= 0x80 >> (column & 7);
        }
      }
      offset += rowBytes;
    }
  }

  // Feed the completed receipt clear of the print head, then request a partial
  // cut. Keep these bytes after every raster band and repeat them per copy.
  singleJob.set(footer, offset);
  if (copies === 1) return singleJob;
  const job = new Uint8Array(singleJob.length * copies);
  for (let copy = 0; copy < copies; copy += 1) job.set(singleJob, copy * singleJob.length);
  return job;
}

export function buildRawBtIntent(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new TypeError("Printer data must be a non-empty byte array");
  const encodedLength = Math.ceil(bytes.length / 3) * 4;
  if (INTENT_PREFIX.length + encodedLength + INTENT_SUFFIX.length > MAX_INTENT_LENGTH) {
    throw new RangeError("Receipt is too long for RawBT. Use system print for this bill.");
  }
  return `${INTENT_PREFIX}${printerBytesToBase64(bytes)}${INTENT_SUFFIX}`;
}

export function printerBytesToBase64(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new TypeError("Printer data must be a non-empty byte array");
  if (typeof btoa !== "function") throw new Error("Direct printing is unavailable. Use system print for this bill.");
  const chunks = [];
  // A multiple of three keeps padding out of intermediate base64 chunks and
  // bounds the arguments passed to fromCharCode on mobile browsers.
  const chunkSize = 24576;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return chunks.join("");
}
