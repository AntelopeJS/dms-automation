const assert = require("node:assert/strict");
const { test } = require("node:test");
const { setTimeout: sleep } = require("node:timers/promises");
require("../dist/runtime/builtins");
const { nodeKinds } = require("../dist/runtime/nodeKinds.js");

const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

void test("a delay longer than one timer can hold still waits, and stops when its run is aborted", async () => {
  const entry = nodeKinds.get("delay");
  assert.ok(entry);
  const aborter = new AbortController();
  const delay = entry.execute(
    { config: { ms: THIRTY_DAYS } },
    {},
    {
      signal: aborter.signal,
      setOutputs: () => undefined,
    },
  );
  const outcome = delay.then(
    () => "ended",
    (/** @type {unknown} */ err) => err instanceof Error && err.name,
  );
  assert.equal(await Promise.race([outcome, sleep(50, "waiting")]), "waiting");
  aborter.abort();
  assert.equal(await outcome, "AbortError");
});
