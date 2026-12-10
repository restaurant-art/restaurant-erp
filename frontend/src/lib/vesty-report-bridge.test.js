import test from "node:test";
import assert from "node:assert/strict";
import { cancelReportRequest, publishReportFigures, reportRequest, requestReportFigures } from "./vesty-report-bridge.js";

test("report figures come from the matching report, with all table sections", async () => {
  let opened;
  const result = requestReportFigures({ name: "Trial Balance", period: { from: "2026-12-01", to: "2026-12-10" } }, report => { opened = report; });
  assert.equal(opened.period.from, "2026-12-01");
  publishReportFigures({ name: "Another branch report", rows: [[999]] });
  assert.equal(reportRequest().name, "Trial Balance");
  publishReportFigures({ name: "Trial Balance", section: "accounts", rows: [[100, 100]] });
  publishReportFigures({ name: "Trial Balance", section: "totals", rows: [[100, 100]] });
  const snapshot = await result;
  assert.equal(snapshot.sections.length, 2);
  assert.deepEqual(snapshot.sections[0].rows, [[100, 100]]);
  assert.equal(reportRequest(), null);
});

test("clearing or changing branch cancels pending figures", async () => {
  const result = requestReportFigures({ name: "Daily sales" }, () => {});
  cancelReportRequest();
  await assert.rejects(result, /cancelled/);
  publishReportFigures({ name: "Daily sales", rows: [[999]] });
  assert.equal(reportRequest(), null);
});

test("a newer request cannot receive the older report's figures", async () => {
  const first = requestReportFigures({ name: "Daily sales" }, () => {});
  const rejected = assert.rejects(first, /cancelled/);
  const second = requestReportFigures({ name: "Customer Statement" }, () => {});
  publishReportFigures({ name: "Daily sales", rows: [[999]] });
  publishReportFigures({ name: "Customer Statement", rows: [[152.51]] });
  await rejected;
  assert.deepEqual((await second).rows, [[152.51]]);
});
