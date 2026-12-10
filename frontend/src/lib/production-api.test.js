import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./production-api.js", import.meta.url), "utf8");
const commandSource = source.slice(source.indexOf("export async function kitchenCommand"), source.indexOf("// Confirmation is online")) .replace("export async", "async");
function harness(commandResult, refresh) {
  const calls = [];
  const context = vm.createContext({
    request: async () => { if (commandResult instanceof Error) throw commandResult; return commandResult; },
    kitchenPath: (store, path) => `${store}/${path}`,
    syncLocalStateKeyToCloud: (key) => { calls.push(key); return refresh; },
    window: { dispatchEvent() {} }, CustomEvent: class {},
  });
  vm.runInContext(commandSource, context);
  return { run: (command, preview = false) => context.kitchenCommand("branch", command, {}, "stable-key", preview), calls };
}

test("confirmed checkout stock commands complete while display refresh is pending", async () => {
  for (const command of ["confirm", "fulfill"]) {
    const result = { effects: [{}] };
    const app = harness(result, new Promise(() => {}));
    const outcome = await Promise.race([app.run(command), new Promise(resolve => setTimeout(() => resolve("blocked"), 100))]);
    assert.equal(outcome, result);
    assert.deepEqual(app.calls, ["vestora-inventory-branch"]);
  }
});

test("stock errors still reject checkout and previews do not refresh inventory", async () => {
  const failed = harness(new Error("Stock rejected"), Promise.resolve());
  await assert.rejects(failed.run("confirm"), /Stock rejected/);
  assert.deepEqual(failed.calls, []);
  const preview = harness({ effects: [{}] }, Promise.resolve());
  await preview.run("confirm", true);
  assert.deepEqual(preview.calls, []);
});

test("non-checkout commands still wait for their inventory refresh", async () => {
  let release;
  const app = harness({ effects: [{}] }, new Promise(resolve => { release = resolve; }));
  let completed = false;
  const pending = app.run("product").then(() => { completed = true; });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(completed, false);
  release();
  await pending;
  assert.equal(completed, true);
});
