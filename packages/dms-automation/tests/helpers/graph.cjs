const assert = require("node:assert/strict");
const { registry } = require("../../dist/runtime/registry.js");
const { isPropertyBag } = require("../../dist/types/guards.js");

/** @typedef {import("@antelopejs/interface-dms-automation").JsonObject} JsonObject */
/** @typedef {import("../../dist/types/graph.js").GraphNode} GraphNode */
/** @typedef {import("../../dist/types/graph.js").TriggerEdge} TriggerEdge */
/** @typedef {import("../../dist/types/graph.js").DataEdge} DataEdge */

/**
 * @param {string} id
 * @param {string} kind
 * @param {string} [typeId]
 * @param {JsonObject} [config]
 * @returns {GraphNode}
 */
function node(id, kind, typeId, config = {}) {
  /** @type {GraphNode} */
  const n = { id, kind, config, position: { x: 0, y: 0 } };
  if (typeId) n.typeId = typeId;
  return n;
}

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

/**
 * @param {string} from
 * @param {string} port
 * @param {string} to
 * @param {string} field
 * @returns {DataEdge}
 */
function wire(from, port, to, field) {
  return {
    id: `${from}.${port}-${to}.${field}`,
    from: { node: from, port },
    to: { node: to, field },
  };
}

/**
 * A stored enabled procedure whose graph is a single trigger node.
 * @param {string} id
 * @param {string} typeId
 * @param {{ name?: string, config?: JsonObject }} [options]
 */
function procedureOn(id, typeId, { name = id, config = {} } = {}) {
  return {
    _id: id,
    name,
    enabled: true,
    graph: JSON.stringify({
      nodes: [node("start", "trigger", typeId, config)],
      triggerEdges: [],
      dataEdges: [],
    }),
    revision: 1,
    version: 1,
  };
}

/**
 * Poll `condition` until it holds or fail after `tries` attempts.
 * @param {() => unknown} condition
 * @param {string} what
 * @param {number} [tries]
 */
async function until(condition, what, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/**
 * The value reached by following `keys` through nested objects and arrays.
 * @param {unknown} root
 * @param {...(string | number)} keys
 * @returns {unknown}
 */
function at(root, ...keys) {
  let current = root;
  for (const key of keys) {
    assert.ok(isPropertyBag(current));
    current = current[key];
  }
  return current;
}

/**
 * The `result` port of a registered data node evaluated on `inputs`.
 * @param {string} id
 * @param {JsonObject} inputs
 * @returns {unknown}
 */
function evaluateResult(id, inputs) {
  const dataNode = registry.getDataNode(id);
  assert.ok(dataNode);
  const output = dataNode.evaluate(inputs);
  assert.ok(isPropertyBag(output));
  return output.result;
}

module.exports = { at, edge, evaluateResult, node, procedureOn, until, wire };
