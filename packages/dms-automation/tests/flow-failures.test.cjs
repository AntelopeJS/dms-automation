const assert = require("node:assert/strict");
const { test } = require("node:test");
const { builtinActions, builtinTriggers } = require("../dist/runtime/builtins");
const { registry } = require("../dist/runtime/registry.js");
const { run } = require("../dist/runtime/executor.js");

/** @typedef {import("@antelopejs/interface-dms-automation").JsonObject} JsonObject */
/** @typedef {import("../dist/types/graph.js").GraphNode} GraphNode */
/** @typedef {import("../dist/types/graph.js").TriggerEdge} TriggerEdge */

for (const t of builtinTriggers) registry.addTrigger(t.id, t);
for (const a of builtinActions) registry.addAction(a.id, a);

/**
 * @param {string} id
 * @param {string} kind
 * @param {string} [typeId]
 * @param {JsonObject} [config]
 * @returns {GraphNode}
 */
function node(id, kind, typeId, config = {}) {
  const n = { id, kind, config, position: { x: 0, y: 0 } };
  if (typeId) n.typeId = typeId;
  return n;
}

const trigger = node("t", "trigger", "manual");

/**
 * @param {string} from
 * @param {string} to
 * @param {string} [branch]
 * @returns {TriggerEdge}
 */
function edge(from, to, branch) {
  /** @type {TriggerEdge} */
  const e = { id: `${from}-${to}`, from: { node: from }, to: { node: to } };
  if (branch) e.from.branch = branch;
  return e;
}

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
