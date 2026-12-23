import test from "node:test";
import assert from "node:assert/strict";
import { createLatestGate } from "../gate.mjs";

test("tokens increase and only the latest is current", () => {
  const gate = createLatestGate();
  const first = gate.next();
  const second = gate.next();
  const third = gate.next();
  assert.ok(second > first);
  assert.ok(third > second);
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), false);
  assert.equal(gate.isCurrent(third), true);
});

test("only the newest request commits when responses resolve out of order", async () => {
  const gate = createLatestGate();
  const committed = [];
  let resolveFirst;
  let resolveSecond;

  const firstPromise = new Promise((resolve) => { resolveFirst = resolve; });
  const secondPromise = new Promise((resolve) => { resolveSecond = resolve; });

  async function request(promise) {
    const token = gate.next();
    const value = await promise;
    if (gate.isCurrent(token)) {
      committed.push(value);
      return true;
    }
    return false;
  }

  const p1 = request(firstPromise);
  const p2 = request(secondPromise);
  resolveSecond("newer");
  assert.equal(await p2, true);
  resolveFirst("older");
  assert.equal(await p1, false);
  assert.deepEqual(committed, ["newer"]);
});

test("invalidate makes outstanding tokens stale and next issues a fresh token", () => {
  const gate = createLatestGate();
  const token = gate.next();
  gate.invalidate();
  assert.equal(gate.isCurrent(token), false);
  const fresh = gate.next();
  assert.equal(gate.isCurrent(fresh), true);
});

test("invalid token types are rejected without throwing", () => {
  const gate = createLatestGate();
  gate.next();
  for (const bad of [undefined, null, "1", {}, [], NaN, 1.5]) {
    assert.equal(gate.isCurrent(bad), false);
  }
});
