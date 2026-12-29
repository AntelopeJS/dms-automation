const assert = require("node:assert/strict");
const { test } = require("node:test");
const { builtinActions, builtinTriggers } = require("../dist/runtime/builtins");
const { registry } = require("../dist/runtime/registry.js");
const { run } = require("../dist/runtime/executor.js");
const { edge, node } = require("./helpers/graph.cjs");

for (const t of builtinTriggers) registry.addTrigger(t.id, t);
for (const a of builtinActions) registry.addAction(a.id, a);

const trigger = node("t", "trigger", "manual");

void test("a Retry that fails fast lets the server answer between attempts", async () => {
  let turns = 0;
  /** @type {NodeJS.Immediate} */
  let turn;
  const count = () => {
    turns += 1;
    turn = setImmediate(count);
  };
  turn = setImmediate(count);
  await run(
    {
      nodes: [
        trigger,
        node("r", "retry", undefined, { maxAttempts: 500 }),
        node("f", "action", "never.registered"),
      ],
      triggerEdges: [edge("t", "r"), edge("r", "f", "body")],
      dataEdges: [],
    },
    "t",
    {},
  );
  clearImmediate(turn);
  assert.ok(turns >= 5, `${turns} turns of the event loop`);
});

void test("a Parallel naming a branch twice runs it once", async () => {
  const result = await run(
    {
      nodes: [
        trigger,
        node("p", "parallel", undefined, { ports: ["a", "a", "b"] }),
        node("log", "action", "log.message", { message: "sent" }),
      ],
      triggerEdges: [edge("t", "p"), edge("p", "log", "a")],
      dataEdges: [],
    },
    "t",
    {},
  );
  const sent = result.logs.entries.filter((e) => e.message === "sent");
  assert.equal(sent.length, 1);
});

void test("a run names the step it died at when steps reject with the same text", async () => {
  registry.addAction("test.reject", {
    id: "test.reject",
    name: "Reject",
    execute() {
      const { promise, reject } = Promise.withResolvers();
      reject("timeout");
      return promise;
    },
  });
  const result = await run(
    {
      nodes: [
        trigger,
        node("g", "tryCatch"),
        node("optional", "action", "test.reject"),
        node("vital", "action", "test.reject"),
      ],
      triggerEdges: [
        edge("t", "g"),
        edge("g", "optional", "try"),
        edge("g", "vital"),
      ],
      dataEdges: [],
    },
    "t",
    {},
  );
  assert.equal(result.errorMessage, "timeout");
  assert.equal(result.failedNodeId, "vital");
});
