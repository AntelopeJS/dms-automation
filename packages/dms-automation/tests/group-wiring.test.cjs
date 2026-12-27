const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  builtinDataNodes,
  builtinTriggers,
} = require("../dist/runtime/builtins");
const { graphIssues } = require("../dist/runtime/graphIssues.js");
const { registry } = require("../dist/runtime/registry.js");
const { run } = require("../dist/runtime/executor.js");
require("./helpers/frontend.cjs");
const {
  graphWithNewGroup,
} = require("../frontend-vue/app/build/composables/editor/groupEdits.ts");
const {
  planNewGroup,
} = require("../frontend-vue/app/build/utils/editor/groupPlan.ts");

/** @typedef {import("@antelopejs/interface-dms-automation").JsonObject} JsonObject */
/** @typedef {import("../dist/types/graph.js").GraphNode} GraphNode */
/** @typedef {import("../dist/types/graph.js").GroupPort} GroupPort */
/** @typedef {import("../dist/types/graph.js").ProcedureGraph} ProcedureGraph */
/** @typedef {import("../dist/types/graph.js").TriggerEdge} TriggerEdge */
/** @typedef {import("../dist/types/graph.js").DataEdge} DataEdge */

for (const t of builtinTriggers) registry.addTrigger(t.id, t);
for (const d of builtinDataNodes) registry.addDataNode(d.id, d);

/** @type {unknown[]} */
let recorded = [];
registry.addAction("test.record", {
  id: "test.record",
  name: "Record",
  execute: async (/** @type {JsonObject} */ inputs) => {
    recorded.push(inputs.value);
  },
});

/**
 * @param {string} id
 * @param {string} kind
 * @param {Partial<GraphNode> & { ports?: GroupPort[]; subgraph?: ProcedureGraph }} [extra]
 */
const node = (id, kind, extra = {}) => ({
  id,
  kind,
  config: {},
  position: { x: 0, y: 0 },
  ...extra,
});

/** @param {string} id @param {string} value */
const record = (id, value) =>
  node(id, "action", { typeId: "test.record", config: { value } });

/**
 * A trigger edge; an end is written `node` or `node.port`.
 *
 * @param {string} from
 * @param {string} to
 * @returns {TriggerEdge}
 */
function edge(from, to) {
  const [source = "", branch] = from.split(".");
  const [target = "", port] = to.split(".");
  return {
    id: `${from}-${to}`,
    from: branch ? { node: source, branch } : { node: source },
    to: port ? { node: target, branch: port } : { node: target },
  };
}

/**
 * A data edge, its ends written `node.port`.
 *
 * @param {string} from
 * @param {string} to
 * @returns {DataEdge}
 */
function wire(from, to) {
  const [source = "", port = ""] = from.split(".");
  const [target = "", field = ""] = to.split(".");
  return {
    id: `${from}-${to}`,
    from: { node: source, port },
    to: { node: target, field },
  };
}

/** @type {GroupPort[]} */
const PORTS = [
  { name: "main", kind: "trigger", direction: "in" },
  { name: "main", kind: "trigger", direction: "out" },
  { name: "v", kind: "data", direction: "in" },
  { name: "v", kind: "data", direction: "out" },
];

/**
 * A group whose sentinels are `in` and `out`.
 *
 * @param {string} id
 * @param {{ nodes?: GraphNode[]; triggerEdges: TriggerEdge[]; dataEdges?: DataEdge[] }} inside
 */
const group = (id, { nodes = [], triggerEdges, dataEdges = [] }) =>
  node(id, "group", {
    ports: PORTS,
    subgraph: {
      nodes: [node("in", "groupInput"), node("out", "groupOutput"), ...nodes],
      triggerEdges,
      dataEdges,
    },
  });

/** @param {string} id @param {GraphNode[]} [nodes] */
const straightThrough = (id, nodes = []) =>
  group(id, {
    nodes,
    triggerEdges: [edge("in.main", "out.main")],
    dataEdges: [wire("in.v", "out.v")],
  });

/**
 * The values the Record steps received, in order.
 *
 * @param {GraphNode[]} nodes
 * @param {TriggerEdge[]} triggerEdges
 * @param {DataEdge[]} [dataEdges]
 */
async function recordedBy(nodes, triggerEdges, dataEdges = []) {
  recorded = [];
  const graph = {
    nodes: [node("t", "trigger", { typeId: "manual" }), ...nodes],
    triggerEdges,
    dataEdges,
  };
  const result = await run(graph, "t", { x: 42 });
  assert.equal(result.status, "ok", result.errorMessage);
  return recorded;
}

void test("a group wired straight from its input to its output passes the run and the value on", async () => {
  assert.deepEqual(
    await recordedBy(
      [straightThrough("g"), record("after", "fallback")],
      [edge("t", "g.main"), edge("g.main", "after")],
      [wire("t.x", "g.v"), wire("g.v", "after.value")],
    ),
    [42],
  );
});

void test("straight-through groups in a row, one of them holding another, pass the run and the value on", async () => {
  const holder = group("b", {
    nodes: [straightThrough("inner")],
    triggerEdges: [
      edge("in.main", "inner.main"),
      edge("inner.main", "out.main"),
    ],
    dataEdges: [wire("in.v", "inner.v"), wire("inner.v", "out.v")],
  });
  assert.deepEqual(
    await recordedBy(
      [straightThrough("a"), holder, record("after", "fallback")],
      [edge("t", "a.main"), edge("a.main", "b.main"), edge("b.main", "after")],
      [wire("t.x", "a.v"), wire("a.v", "b.v"), wire("b.v", "after.value")],
    ),
    [42],
  );
});

void test("a group that both runs a step and lets the run through does both, once each", async () => {
  const both = group("g", {
    nodes: [record("inside", "inside")],
    triggerEdges: [edge("in.main", "inside"), edge("in.main", "out.main")],
  });
  const values = await recordedBy(
    [both, record("after", "after")],
    [edge("t", "g.main"), edge("g.main", "after")],
  );
  assert.deepEqual(new Set(values), new Set(["after", "inside"]));
  assert.equal(values.length, 2);
});

void test("straight-through groups that feed each other in a loop give no value", async () => {
  assert.deepEqual(
    await recordedBy(
      [straightThrough("a"), straightThrough("b"), record("after", "fallback")],
      [edge("t", "after")],
      [wire("a.v", "b.v"), wire("b.v", "a.v"), wire("b.v", "after.value")],
    ),
    ["fallback"],
  );
});

void test("an edge to or from a group that names no port uses the main one", async () => {
  const one = group("g", {
    nodes: [record("inside", "inside")],
    triggerEdges: [edge("in.main", "inside"), edge("inside", "out.main")],
  });
  assert.deepEqual(
    await recordedBy(
      [one, record("after", "after")],
      [edge("t", "g"), edge("g", "after")],
    ),
    ["inside", "after"],
  );
});

for (const selected of ["before", "g"]) {
  void test(`grouping "${selected}", next to or as a group with a named port, keeps every step running`, async () => {
    const existing = node("g", "group", {
      ports: [{ name: "go", kind: "trigger", direction: "in" }],
      subgraph: {
        nodes: [
          node("in", "groupInput"),
          node("out", "groupOutput"),
          record("inside", "inside"),
        ],
        triggerEdges: [edge("in.go", "inside")],
        dataEdges: [],
      },
    });
    const graph = {
      nodes: [
        node("t", "trigger", { typeId: "manual" }),
        record("before", "before"),
        existing,
      ],
      triggerEdges: [edge("t", "before"), edge("before.main", "g.go")],
      dataEdges: [],
    };
    const selection = new Set([selected]);
    const plan = planNewGroup(graph, selection, "new", {
      currentGraph: { value: graph },
      nodeKinds: { value: [] },
      triggerTypes: { value: [] },
      actionTypes: { value: [] },
      dataNodeTypes: { value: [] },
    });
    recorded = [];
    const grouped = graphWithNewGroup(graph, selection, "New", plan);
    const result = await run(grouped, "t", {});
    assert.equal(result.status, "ok", result.errorMessage);
    assert.deepEqual(recorded, ["before", "inside"]);
  });
}

void test("a loop of data nodes that passes through a group is reported on the graph's own nodes", () => {
  const add = (/** @type {string} */ id) =>
    node(id, "data", { typeId: "math.add" });
  const subgraph = {
    nodes: [node("in", "groupInput"), node("out", "groupOutput"), add("sum")],
    triggerEdges: [],
    dataEdges: [wire("in.v", "sum.a"), wire("sum.result", "out.v")],
  };
  const looped = {
    nodes: [
      node("t", "trigger", { typeId: "manual" }),
      add("a"),
      node("g", "group", { ports: PORTS, subgraph }),
    ],
    triggerEdges: [edge("t", "g.main")],
    dataEdges: [wire("a.result", "g.v"), wire("g.v", "a.a")],
  };
  const errors = graphIssues(looped).filter((i) => i.severity === "error");
  assert.deepEqual(
    errors.map(({ code, params }) => ({ code, params })),
    [{ code: "dataCycle", params: { nodes: "a, g" } }],
  );
  const open = { ...looped, dataEdges: [wire("a.result", "g.v")] };
  assert.deepEqual(
    graphIssues(open).filter((i) => i.severity === "error"),
    [],
  );
});
