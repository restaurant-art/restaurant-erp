import test from "node:test";
import assert from "node:assert/strict";
import { purchaseFacts, rankCustomers } from "./crm-profit.js";

test("city and category rankings allocate only matching lines and count each bill once", () => {
  const bill = { customerLocation: "Calicut", total: 240, tax: 0, items: [
    { category: "Rice", qty: 2, price: 100, cost: 40, unitConversion: 2 },
    { category: "Oil", qty: 1, price: 40 },
  ] };
  const facts = purchaseFacts([{ id: "1", bill }], new Map([["1", ["Alice", "123"]]]), item => item.category);
  assert.equal(rankCustomers(facts, { sort: "sales" })[0].segment, "Cost unavailable");
  const [row] = rankCustomers(facts, { city: "Calicut", category: "Rice", sort: "profit" });
  assert.deepEqual([row.visits, row.sales, row.profit, row.margin, row.segment], [1, 20000, 4000, 20, "Medium profit"]);
  assert.deepEqual(rankCustomers(facts, { city: "Kochi", sort: "sales" }), []);
});

test("profit bands classify losses, break-even and both margin boundaries", () => {
  const facts = [101,100,90,75].map((cost,id) => ({ id, name: String(id), sales: 100, cost, bill: {} }));
  assert.deepEqual(rankCustomers(facts, { sort: "profit" }).map(row => row.segment), ["High profit","Medium profit","Low profit","Negative profit"]);
  assert.equal(rankCustomers(facts, { sort: "sales", band: "Negative profit" }).length, 1);
});
