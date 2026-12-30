const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../dist/runtime/builtins");
const { run } = require("../dist/runtime/executor.js");
const { flattenGroups } = require("../dist/runtime/flatten.js");
const {
  graphIssues,
  hasBlockingIssue,
} = require("../dist/runtime/graphIssues.js");
const { placedTooMany } = require("../dist/runtime/placedParts.js");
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

/**
 * The problems about what the groups of a graph place in it.
 *
 * @param {ReturnType<typeof procedure>} graph
 * @param {ReadonlyMap<string, ReturnType<typeof template>>} templates
 */
const placedIssues = (graph, templates) =>
  graphIssues(graph, { enabling: true, templates }).filter(({ code }) =>
    code.startsWith("groupsTooLarge"),
  );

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

void test("a run refuses an edge that joins too many steps of two templates, and the graph warns", async () => {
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
  const joined = [edge("a", "b", { fromPort: "done", toPort: "start" })];
  assert.deepEqual(placedIssues(procedure(nodes), templates), []);
  const [issue] = placedIssues(procedure(nodes, joined), templates);
  assert.deepEqual(
    [issue.nodeId, issue.params?.count],
    ["a", 2 * 302 + 150 * 150 - 1],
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

void test("a graph warns on the group that takes it past what a run accepts", async () => {
  const graph = procedure([instance("a", "half"), instance("b", "half")]);
  const placing = (/** @type {number} */ parts) =>
    new Map([["half", template(steps(parts - 2))]]);
  assert.deepEqual(placedIssues(graph, placing(LIMIT / 2)), []);
  assert.equal(await outcome(graph, placing(LIMIT / 2)), "ok");

  const past = placedIssues(graph, placing(LIMIT / 2 + 1));
  assert.deepEqual(past, [
    {
      severity: "warning",
      code: "groupsTooLarge",
      params: { count: 10_002, max: 10_000 },
      message:
        "the groups and templates place 10002 nodes and edges, more than the 10000 a run allows: it will fail",
      nodeId: "b",
    },
  ]);
  assert.equal(hasBlockingIssue(past), false);
  assert.equal(await outcome(graph, placing(LIMIT / 2 + 1)), REFUSED);
});

void test("a graph warns one node past the limit, local groups included", () => {
  const { subgraph } = template([instance("t", "big")]);
  const graph = procedure([{ ...instance("g", ""), subgraph }]);
  const placing = (/** @type {number} */ parts) =>
    new Map([["big", template(steps(parts - 2))]]);
  assert.deepEqual(placedIssues(graph, placing(LIMIT - 3)), []);
  const [issue] = placedIssues(graph, placing(LIMIT - 2));
  assert.deepEqual([issue.nodeId, issue.params?.count], ["g", LIMIT + 1]);
});

void test("a graph counts templates that multiply without expanding them", () => {
  const graph = procedure([instance("g", "d0")]);
  const [issue] = placedIssues(graph, doubling);
  assert.deepEqual(issue.params, { count: 7 * 2 ** 14 - 4, max: LIMIT });
});

void test("a graph warns without a count when its templates cannot all be read", () => {
  const graph = procedure([instance("g", "d0"), instance("h", "missing")]);
  const looping = new Map([
    [
      "loop",
      template([...steps(LIMIT), instance("a", "loop"), instance("b", "loop")]),
    ],
  ]);
  for (const issues of [
    placedIssues(graph, doubling),
    placedIssues(procedure([instance("g", "loop")]), looping),
  ]) {
    assert.deepEqual(
      issues.map(({ code, params, nodeId }) => ({ code, params, nodeId })),
      [{ code: "groupsTooLargeToCount", params: { max: LIMIT }, nodeId: "g" }],
    );
  }
});

void test("placedTooMany matches implicit main trigger branches and data edges across boundaries", () => {
  const ends = steps(150);
  const templates = new Map([
    [
      "from",
      {
        subgraph: {
          nodes: [
            node("in", "groupInput"),
            node("out", "groupOutput"),
            ...ends,
          ],
          triggerEdges: ends.map(({ id }) => ({
            id: `t-${id}`,
            from: { node: id },
            to: { node: "out" },
          })),
          dataEdges: ends.map(({ id }) => ({
            id: `d-${id}`,
            from: { node: id, port: "value" },
            to: { node: "out", field: "payload" },
          })),
        },
      },
    ],
    [
      "to",
      {
        subgraph: {
          nodes: [
            node("in", "groupInput"),
            node("out", "groupOutput"),
            ...ends,
          ],
          triggerEdges: ends.map(({ id }) => ({
            id: `t-${id}`,
            from: { node: "in", branch: "main" },
            to: { node: id },
          })),
          dataEdges: ends.map(({ id }) => ({
            id: `d-${id}`,
            from: { node: "in", port: "payload" },
            to: { node: id, field: "input" },
          })),
        },
      },
    ],
  ]);
  const nodes = [
    node("t", "trigger", { typeId: "manual" }),
    instance("a", "from"),
    instance("b", "to"),
  ];
  assert.ok(
    placedTooMany(
      {
        nodes,
        triggerEdges: [
          { id: "ab", from: { node: "a" }, to: { node: "b", branch: "main" } },
        ],
        dataEdges: [],
      },
      templates,
    ),
  );
  assert.ok(
    placedTooMany(
      {
        nodes,
        triggerEdges: [],
        dataEdges: [
          {
            id: "dab",
            from: { node: "a", port: "payload" },
            to: { node: "b", field: "payload" },
          },
        ],
      },
      templates,
    ),
  );
});

void test("flattenGroups rewires implicit main trigger branches and data edges across boundaries", () => {
  const templates = new Map([
    [
      "s1",
      {
        subgraph: {
          nodes: [
            node("in", "groupInput"),
            node("out", "groupOutput"),
            node("x", "merge"),
          ],
          triggerEdges: [
            { id: "t1", from: { node: "x" }, to: { node: "out" } },
          ],
          dataEdges: [
            {
              id: "d1",
              from: { node: "x", port: "v" },
              to: { node: "out", field: "p" },
            },
          ],
        },
      },
    ],
    [
      "s2",
      {
        subgraph: {
          nodes: [
            node("in", "groupInput"),
            node("out", "groupOutput"),
            node("y", "merge"),
          ],
          triggerEdges: [
            {
              id: "t2",
              from: { node: "in", branch: "main" },
              to: { node: "y" },
            },
          ],
          dataEdges: [
            {
              id: "d2",
              from: { node: "in", port: "p" },
              to: { node: "y", field: "in" },
            },
          ],
        },
      },
    ],
  ]);
  const flat = flattenGroups(
    {
      nodes: [instance("a", "s1"), instance("b", "s2")],
      triggerEdges: [
        { id: "ab", from: { node: "a" }, to: { node: "b", branch: "main" } },
      ],
      dataEdges: [
        {
          id: "dab",
          from: { node: "a", port: "p" },
          to: { node: "b", field: "p" },
        },
      ],
    },
    templates,
  );
  assert.deepEqual(
    flat.triggerEdges.map(({ from, to }) => `${from.node}>${to.node}`),
    ["a__x>b__y"],
  );
  assert.deepEqual(
    flat.dataEdges.map(
      ({ from, to }) => `${from.node}.${from.port}>${to.node}.${to.field}`,
    ),
    ["a__x.v>b__y.in"],
  );
});
