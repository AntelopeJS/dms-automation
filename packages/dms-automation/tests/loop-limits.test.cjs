const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../dist/runtime/builtins");
const { nodeKinds } = require("../dist/runtime/nodeKinds.js");

const LIMIT = 10_000;

/** The inputs that make each loop kind run `count` iterations. */
const LOOPS = {
  /** @param {number} count */
  forRange: (count) => ({ start: 0, end: count, step: 1 }),
  /** @param {number} count */
  foreach: (count) => ({ items: Array.from({ length: count }, () => 0) }),
};

/**
 * Runs a loop on its own, its body only counting.
 *
 * @param {string} kind
 * @param {import("@antelopejs/interface-dms-automation").JsonObject} inputs
 * @param {() => void} body
 */
async function loop(kind, inputs, body) {
  const entry = nodeKinds.get(kind);
  assert.ok(entry);
  await entry.execute({}, inputs, {
    log: () => undefined,
    setOutputs: () => undefined,
    fireTrigger: async () => body(),
  });
}

for (const [kind, inputsFor] of Object.entries(LOOPS)) {
  void test(`${kind} runs 10 000 iterations, and refuses one more before the first one`, async () => {
    let fired = 0;
    const body = () => {
      fired += 1;
    };
    await assert.rejects(
      loop(kind, inputsFor(LIMIT + 1), body),
      new RegExp(
        `^Error: ${kind} would run 10001 iterations, more than the 10000 allowed$`,
      ),
    );
    assert.equal(fired, 0);
    await loop(kind, inputsFor(LIMIT), body);
    assert.equal(fired, LIMIT);
  });

  void test(`${kind} lets other work through while a long loop runs`, async () => {
    let fired = 0;
    let firedBefore = LIMIT;
    setImmediate(() => {
      firedBefore = fired;
    });
    await loop(kind, inputsFor(LIMIT), () => {
      fired += 1;
    });
    assert.ok(firedBefore < LIMIT / 10, `${firedBefore} iterations ran first`);
  });
}

for (const [start, end, step, expected] of [
  [0, 1, 0.1, 10],
  [1, 0, -0.1, 10],
  [0, 0.9, 0.3, 3],
  [0, 1, 0.3, 4],
  [2 ** 53, 2 ** 53 + 2, 1, 2],
]) {
  void test(`forRange from ${start} to ${end} by ${step} runs ${expected} iterations`, async () => {
    let fired = 0;
    await loop("forRange", { start, end, step }, () => {
      fired += 1;
      if (fired > expected) throw new Error("one iteration too many");
    });
    assert.equal(fired, expected);
  });
}
