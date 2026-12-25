const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../dist/runtime/builtins");
const { run } = require("../dist/runtime/executor.js");
const { walkPlacedNodes } = require("../dist/runtime/resolveSubgraph.js");

const LIMIT = 10_000;
const REFUSED =
  "the groups and templates place more than the 10000 nodes and edges allowed";

/**
 * @typedef {import("../dist/types/graph.js").GraphNode & {
 *   templateId?: string;
 *   ports?: import("../dist/types/graph.js").GroupPort[];
 * }} FixtureNode
 */

/**
 * @param {string} id
 * @param {string} kind
 * @param {Partial<FixtureNode>} [extra]
 * @returns {FixtureNode}
 */
const node = (id, kind, extra = {}) => ({
  id,
  kind,
  config: {},
  position: { x: 0, y: 0 },
  ...extra,
});

/** @param {string} id @param {string} templateId */
const instance = (id, templateId) =>
  node(id, "group", {
    templateId,
    ports: [
      { name: "start", kind: "trigger", direction: "in" },
      { name: "done", kind: "trigger", direction: "out" },
    ],
  });

/** @param {number} count */
const steps = (count) =>
  Array.from({ length: count }, (_, i) => node(`s${i}`, "merge"));

/**
 * An edge out of `from` and into `to`, through the ports of `instance`.
 *
 * @param {string} from
 * @param {string} to
 * @param {{ fromPort?: string; toPort?: string }} ports
 */
const edge = (from, to, { fromPort, toPort }) => ({
  id: `${from}-${to}`,
  from: { node: from, branch: fromPort },
  to: { node: to, branch: toPort },
});

/**
 * @param {FixtureNode[]} nodes
 * @param {import("../dist/types/graph.js").TriggerEdge[]} [triggerEdges]
 */
const template = (nodes, triggerEdges = []) => ({
  subgraph: {
    nodes: [node("in", "groupInput"), node("out", "groupOutput"), ...nodes],
    triggerEdges,
    dataEdges: [],
  },
});

/**
 * @param {FixtureNode[]} nodes
 * @param {import("../dist/types/graph.js").TriggerEdge[]} [triggerEdges]
 */
const procedure = (nodes, triggerEdges = []) => ({
  nodes: [node("t", "trigger", { typeId: "manual" }), ...nodes],
  triggerEdges,
  dataEdges: [],
});

/** Templates that each place the next one twice: 2 ** 14 of the last. */
const doubling = new Map([
  ["d14", template(steps(1))],
  ...Array.from(
    { length: 14 },
    (_, i) =>
      /** @type {const} */ ([
        `d${i}`,
        template([instance("a", `d${i + 1}`), instance("b", `d${i + 1}`)]),
      ]),
  ),
]);

/**
 * @param {ReturnType<typeof procedure>} graph
 * @param {ReadonlyMap<string, ReturnType<typeof template>>} templates
 */
async function outcome(graph, templates) {
  const result = await run(graph, "t", {}, { templateCache: templates });
  return result.status === "ok" ? "ok" : result.errorMessage;
}

void test("a run accepts templates that place 10 000 nodes and edges, and no more", async () => {
  const graph = procedure([instance("g", "big")]);
  const placing = (/** @type {number} */ parts) =>
    new Map([["big", template(steps(parts - 2))]]);
  assert.equal(await outcome(graph, placing(LIMIT)), "ok");
  assert.equal(await outcome(graph, placing(LIMIT + 1)), REFUSED);
});

void test("the steps of the procedure itself do not count", async () => {
  const graph = procedure([instance("g", "small"), ...steps(LIMIT)]);
  assert.equal(await outcome(graph, new Map([["small", template([])]])), "ok");
});

void test("a run refuses templates that multiply by placing each other", async () => {
  assert.equal(
    await outcome(procedure([instance("g", "d0")]), doubling),
    REFUSED,
  );
});

void test("a run refuses an edge that joins too many steps of two templates", async () => {
  const ends = steps(150);
  const templates = new Map([
    [
      "from",
      template(
        ends,
        ends.map(({ id }) => edge(id, "out", { toPort: "done" })),
      ),
    ],
    [
      "to",
      template(
        ends,
        ends.map(({ id }) => edge("in", id, { fromPort: "start" })),
      ),
    ],
  ]);
  const nodes = [instance("a", "from"), instance("b", "to")];
  assert.equal(await outcome(procedure(nodes), templates), "ok");
  assert.equal(
    await outcome(
      procedure(nodes, [edge("a", "b", { fromPort: "done", toPort: "start" })]),
      templates,
    ),
    REFUSED,
  );
});

void test("the library's walk stops entering templates past the limit, and still reaches the procedure's own steps", () => {
  const graph = procedure([instance("g", "d0"), ...steps(LIMIT + 1)]);
  const placed = [...walkPlacedNodes(graph, doubling)];
  const own = placed.filter(({ viaTemplate }) => !viaTemplate);
  assert.equal(own.length, graph.nodes.length);
  const inTemplates = placed.length - own.length;
  assert.ok(inTemplates >= LIMIT, `${inTemplates} nodes`);
  assert.ok(inTemplates < LIMIT * 1.01, `${inTemplates} nodes`);
});
