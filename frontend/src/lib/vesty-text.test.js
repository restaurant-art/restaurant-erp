import test from "node:test";
import assert from "node:assert/strict";
import { readableVestyText } from "./vesty-text.js";

test("provider table formatting preserves financial labels and zero values", () => {
  const text = readableVestyText("**Balances**\n| Customer | Due | Available |\n|---|---:|---:|\n| Ann | ₹152.51 | 0 |\n| Ben | ₹580 | Unlimited |");
  assert.match(text, /Customer: Ann\nDue: ₹152.51\nAvailable: 0/);
  assert.match(text, /Customer: Ben\nDue: ₹580\nAvailable: Unlimited/);
  assert.doesNotMatch(text, /\*\*|\|---/);
});

test("ordinary answers are retained without executing HTML", () => {
  assert.equal(readableVestyText("Saved stock: 18 PCS\n<script>alert(1)</script>"), "Saved stock: 18 PCS\n<script>alert(1)</script>");
});
