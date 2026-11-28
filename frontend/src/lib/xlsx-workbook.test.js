import test from "node:test";
import assert from "node:assert/strict";
import { tableWorkbook } from "./xlsx-workbook.js";

test("report export is an XLSX workbook with usable numbers and inert text", async () => {
  const workbook = tableWorkbook(["Bill", "Amount", "Count"], [["=HYPERLINK(\"bad\")", 42.5, 2], ["₹ invoice & <test>", 0, 0]], "Sales/Today");
  assert.equal(workbook.type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const bytes = new Uint8Array(await workbook.arrayBuffer());
  assert.equal(new DataView(bytes.buffer).getUint32(0, true), 0x04034b50);
  const content = new TextDecoder().decode(bytes);
  assert.match(content, /xl\/worksheets\/sheet1\.xml/);
  assert.match(content, /sheet name="Sales Today"/);
  assert.match(content, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK/);
  assert.match(content, /<c r="B2"><v>42\.5<\/v><\/c>/);
  assert.match(content, /₹ invoice &amp; &lt;test&gt;/);
  assert.doesNotMatch(content, /<f>/);
});
