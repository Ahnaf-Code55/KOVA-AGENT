import test from "node:test";
import assert from "node:assert/strict";
import { debounce } from "../debounce.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("forwards the latest arguments and preserves this", async () => {
  const calls = [];
  const receiver = {
    prefix: "ctx",
    handler: debounce(function (value, suffix) {
      calls.push(`${this.prefix}:${value}:${suffix}`);
      return calls.length;
    }, 15),
  };

  receiver.handler("first", "x");
  receiver.handler("second", "y");
  receiver.handler("latest", "z");
  assert.equal(receiver.handler.pending(), true);
  await sleep(40);

  assert.deepEqual(calls, ["ctx:latest:z"]);
  assert.equal(receiver.handler.pending(), false);
});

test("cancel clears a pending call and allows later calls", async () => {
  let calls = 0;
  const run = debounce(() => { calls += 1; }, 15);
  run();
  assert.equal(run.pending(), true);
  run.cancel();
  assert.equal(run.pending(), false);
  await sleep(35);
  assert.equal(calls, 0);

  run();
  await sleep(35);
  assert.equal(calls, 1);
});

test("flush invokes immediately with latest args and returns its value", async () => {
  const seen = [];
  const run = debounce((value) => {
    seen.push(value);
    return `flushed:${value}`;
  }, 50);

  assert.equal(run.flush(), undefined);
  run("a");
  run("b");
  assert.equal(run.flush(), "flushed:b");
  assert.equal(run.pending(), false);
  assert.deepEqual(seen, ["b"]);
  await sleep(70);
  assert.deepEqual(seen, ["b"]);
  assert.equal(run.flush(), undefined);

  run("c");
  await sleep(70);
  assert.deepEqual(seen, ["b", "c"]);
});

test("pending reflects timer state", async () => {
  const run = debounce(() => {}, 20);
  assert.equal(run.pending(), false);
  run();
  assert.equal(run.pending(), true);
  await sleep(40);
  assert.equal(run.pending(), false);
});
