const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  builtinDataNodes,
  builtinTriggers,
} = require("../dist/runtime/builtins");
const { registry } = require("../dist/runtime/registry.js");
const { run } = require("../dist/runtime/executor.js");
const { edge, node, wire } = require("./helpers/graph.cjs");

/** @typedef {import("../dist/types/dataValue.js").DataValue} DataValue */
/** @typedef {import("@antelopejs/interface-dms-automation").JsonObject} JsonObject */

for (const t of builtinTriggers) registry.addTrigger(t.id, t);
for (const d of builtinDataNodes) registry.addDataNode(d.id, d);

/** @type {DataValue[]} */
let recorded = [];
registry.addAction("test.record", {
  id: "test.record",
  name: "Record",
  execute: async (/** @type {JsonObject} */ inputs) => {
    recorded.push(inputs.value);
  },
});

void test("an If fed by a data node on the loop's value picks the branch of each item", async () => {
  recorded = [];
  const result = await run(
    {
      nodes: [
        node("t", "trigger", "manual"),
        node("e", "foreach", undefined, { items: [1, 5, 9] }),
        node("gt", "data", "compare.gt", { b: 3 }),
        node("if", "if"),
        node("yes", "action", "test.record", { value: "then" }),
        node("no", "action", "test.record", { value: "else" }),
      ],
      triggerEdges: [
        edge("t", "e"),
        edge("e", "if", "body"),
        edge("if", "yes", "then"),
        edge("if", "no", "else"),
      ],
      dataEdges: [
        wire("e", "value", "gt", "a"),
        wire("gt", "result", "if", "cond"),
      ],
    },
    "t",
    {},
  );
  assert.equal(result.status, "ok");
  assert.deepEqual(recorded, ["else", "then", "then"]);
});

void test("a data node two steps from the loop's value follows each item", async () => {
  recorded = [];
  const result = await run(
    {
      nodes: [
        node("t", "trigger", "manual"),
        node("e", "foreach", undefined, { items: [1, 5, 9] }),
        node("m", "data", "math.add", { b: 100 }),
        node("n", "data", "math.add", { b: 1000 }),
        node("l", "action", "test.record"),
      ],
      triggerEdges: [edge("t", "e"), edge("e", "l", "body")],
      dataEdges: [
        wire("e", "value", "m", "a"),
        wire("m", "result", "n", "a"),
        wire("n", "result", "l", "value"),
      ],
    },
    "t",
    {},
  );
  assert.equal(result.status, "ok");
  assert.deepEqual(recorded, [1101, 1105, 1109]);
});

registry.addAction("test.failOn", {
  id: "test.failOn",
  name: "Fail on",
  execute: async (/** @type {JsonObject} */ { value, bad }) => {
    if (value === bad) throw new Error("refused");
  },
});

void test("a Try/Catch in a loop gives no error for an item that succeeds after one that failed", async () => {
  recorded = [];
  const result = await run(
    {
      nodes: [
        node("t", "trigger", "manual"),
        node("e", "foreach", undefined, { items: ["a", "b"] }),
        node("guard", "tryCatch"),
        node("call", "action", "test.failOn", { bad: "a" }),
        node("l", "action", "test.record"),
      ],
      triggerEdges: [
        edge("t", "e"),
        edge("e", "guard", "body"),
        edge("guard", "call", "try"),
        edge("guard", "l", "main"),
      ],
      dataEdges: [
        wire("e", "value", "call", "value"),
        wire("guard", "error", "l", "value"),
      ],
    },
    "t",
    {},
  );
  assert.equal(result.status, "ok");
  assert.deepEqual(recorded, ["refused", undefined]);
});

for (const [kind, field, inputs] of /** @type {const} */ ([
  ["foreach", "items", [[1, 2], []]],
  ["forRange", "end", [2, 0]],
])) {
  void test(`a nested ${kind} that runs no iteration gives no value of the previous outer item`, async () => {
    recorded = [];
    const result = await run(
      {
        nodes: [
          node("t", "trigger", "manual"),
          node("outer", "foreach", undefined, { items: [...inputs] }),
          node("inner", kind),
          node("l", "action", "test.record"),
        ],
        triggerEdges: [
          edge("t", "outer"),
          edge("outer", "inner", "body"),
          edge("inner", "l", "main"),
        ],
        dataEdges: [
          wire("outer", "value", "inner", field),
          wire("inner", "index", "l", "value"),
        ],
      },
      "t",
      {},
    );
    assert.equal(result.status, "ok");
    assert.deepEqual(recorded, [1, undefined]);
  });
}
