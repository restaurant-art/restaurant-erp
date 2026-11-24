import test from "node:test";
import assert from "node:assert/strict";
import { receiptWidthDots, buildRasterReceiptJob, buildRawBtIntent } from "./escpos-raster.js";

function image(width = 576, height = 1) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}

function setPixel(receipt, x, y, rgba) {
  receipt.data.set(rgba, (y * receipt.width + x) * 4);
}

// Decode the transport as a printer would: consume declared raster lengths,
// rather than searching the pixel payload for bytes resembling ESC commands.
function decodeJob(bytes) {
  const copies = [];
  let offset = 0;
  while (offset < bytes.length) {
    assert.deepEqual([...bytes.slice(offset, offset + 5)], [0x1b, 0x40, 0x1b, 0x61, 0]);
    offset += 5;
    const bands = [];
    while (bytes[offset] === 0x1d && bytes[offset + 1] === 0x76) {
      assert.deepEqual([...bytes.slice(offset, offset + 4)], [0x1d, 0x76, 0x30, 0]);
      const widthBytes = bytes[offset + 4] + bytes[offset + 5] * 256;
      const height = bytes[offset + 6] + bytes[offset + 7] * 256;
      offset += 8;
      assert.ok(widthBytes > 0 && height > 0 && height <= 255);
      const data = bytes.slice(offset, offset + widthBytes * height);
      assert.equal(data.length, widthBytes * height);
      offset += data.length;
      bands.push({ widthBytes, height, data });
    }
    assert.deepEqual([...bytes.slice(offset, offset + 3)], [0x1b, 0x64, 4]);
    offset += 3;
    let cut = false;
    if (bytes[offset] === 0x1d && bytes[offset + 1] === 0x56) {
      assert.deepEqual([...bytes.slice(offset, offset + 3)], [0x1d, 0x56, 1]);
      offset += 3;
      cut = true;
    }
    copies.push({ bands, cut });
  }
  assert.equal(offset, bytes.length);
  return copies;
}

test("paper widths use 48-byte and 72-byte raster rows", () => {
  assert.equal(receiptWidthDots("58mm"), 384);
  assert.equal(receiptWidthDots("80mm"), 576);
  assert.equal(receiptWidthDots(), 576);
  assert.equal(decodeJob(buildRasterReceiptJob(image(384), { paper: "58mm" }))[0].bands[0].widthBytes, 48);
  assert.equal(decodeJob(buildRasterReceiptJob(image()))[0].bands[0].widthBytes, 72);
});

test("packs black pixels most-significant-bit first across row boundaries", () => {
  const receipt = image(576, 2);
  setPixel(receipt, 0, 0, [0, 0, 0, 255]);
  setPixel(receipt, 7, 0, [0, 0, 0, 255]);
  setPixel(receipt, 8, 0, [0, 0, 0, 255]);
  setPixel(receipt, 575, 1, [0, 0, 0, 255]);
  const data = decodeJob(buildRasterReceiptJob(receipt))[0].bands[0].data;
  assert.equal(data[0], 0x81);
  assert.equal(data[1], 0x80);
  assert.equal(data[71], 0);
  assert.equal(data[72], 0);
  assert.equal(data[143], 1);
});

test("composites alpha onto white and thresholds luminance below 128", () => {
  const receipt = image();
  const pixels = [
    [0, 0, 0, 0], [0, 0, 0, 127], [0, 0, 0, 128], [127, 127, 127, 255],
    [128, 128, 128, 255], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255],
  ];
  pixels.forEach((pixel, index) => setPixel(receipt, index, 0, pixel));
  const data = decodeJob(buildRasterReceiptJob(receipt))[0].bands[0].data;
  assert.equal(data[0], 0b00110101);
  assert.ok(data.slice(1).every((value) => value === 0));
});

test("bands a long image without cutting or adding feeds between raster bands", () => {
  const receipt = image(576, 511);
  setPixel(receipt, 0, 254, [0, 0, 0, 255]);
  setPixel(receipt, 1, 255, [0, 0, 0, 255]);
  setPixel(receipt, 2, 510, [0, 0, 0, 255]);
  const [copy] = decodeJob(buildRasterReceiptJob(receipt));
  assert.deepEqual(copy.bands.map((band) => band.height), [255, 255, 1]);
  assert.equal(copy.bands[0].data[254 * 72], 0x80);
  assert.equal(copy.bands[1].data[0], 0x40);
  assert.equal(copy.bands[2].data[0], 0x20);
  assert.equal(copy.cut, true);
});

test("each copy initializes, prints the complete receipt, feeds and then partially cuts", () => {
  const receipt = image(384, 256);
  const job = buildRasterReceiptJob(receipt, { paper: "58mm", copies: 3 });
  const copies = decodeJob(job);
  assert.equal(copies.length, 3);
  assert.ok(copies.every((copy) => copy.cut && copy.bands.reduce((height, band) => height + band.height, 0) === 256));
  const singleLength = job.length / 3;
  assert.deepEqual(job.slice(0, singleLength), job.slice(singleLength, singleLength * 2));
  assert.deepEqual([...job.slice(-6)], [0x1b, 0x64, 4, 0x1d, 0x56, 1]);
});

test("disabling auto cut still feeds the completed receipt without sending a cut", () => {
  const job = buildRasterReceiptJob(image(), { autoCut: false, copies: 2 });
  assert.deepEqual(decodeJob(job).map((copy) => copy.cut), [false, false]);
  assert.deepEqual([...job.slice(-3)], [0x1b, 0x64, 4]);
});

test("rejects invalid image dimensions, RGBA storage and copy counts before allocating a job", () => {
  for (const receipt of [null, {}, image(384), { width: 576, height: 0 }, { width: 576, height: 12001 }, { width: 576, height: 1.5 }]) {
    assert.throws(() => buildRasterReceiptJob(receipt), /Receipt/);
  }
  assert.throws(() => buildRasterReceiptJob({ width: 576, height: 1, data: new Uint8Array(576) }), /RGBA/);
  assert.throws(() => buildRasterReceiptJob({ width: 576, height: 1, data: new Uint16Array(576 * 4) }), /RGBA/);
  for (const copies of [0, 6, -1, 1.5, "2", NaN, Infinity]) {
    assert.throws(() => buildRasterReceiptJob(image(), { copies }), /copies/);
  }
  assert.throws(() => buildRasterReceiptJob(image(), { autoCut: "false" }), /Auto cut/);
});

test("RawBT handoff round-trips binary data over multiple base64 chunks", () => {
  const bytes = Uint8Array.from({ length: 70001 }, (_, index) => index % 256);
  const intent = buildRawBtIntent(bytes);
  assert.ok(intent.startsWith("intent:base64,"));
  assert.ok(intent.endsWith("#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;"));
  const encoded = intent.slice("intent:base64,".length, intent.indexOf("#Intent;"));
  assert.deepEqual(new Uint8Array(Buffer.from(encoded, "base64")), bytes);
});

test("RawBT size guard rejects overlong bills before attempting base64 encoding", () => {
  assert.throws(() => buildRawBtIntent(new Uint8Array(375000)), /too long.*Use system print/);
  assert.throws(() => buildRawBtIntent(new Uint8Array()), /non-empty byte array/);
  assert.throws(() => buildRawBtIntent([1, 2, 3]), /byte array/);
});
