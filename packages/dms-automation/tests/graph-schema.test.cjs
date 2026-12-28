const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const {
  builtinActions,
  builtinDataNodes,
  builtinTriggers,
} = require("../dist/runtime/builtins");
const { registry } = require("../dist/runtime/registry.js");
const { procedureGraphSchema } = require("../dist/routes/graphSchema.js");
const { ProceduresController } = require("../dist/routes/procedures.js");
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { isPropertyBag } = require("../dist/types/guards.js");

for (const t of builtinTriggers) registry.addTrigger(t.id, t);
for (const a of builtinActions) registry.addAction(a.id, a);
for (const d of builtinDataNodes) registry.addDataNode(d.id, d);

/** @param {Record<string, unknown>} config */
const graphWith = (config) => ({
  nodes: [
    {
      id: "a",
      kind: "action",
      typeId: "log.message",
      config,
      position: { x: 0, y: 0 },
    },
  ],
  triggerEdges: [],
  dataEdges: [],
});

void test("a node config keeps the values JSON cannot hold that it holds today", () => {
  const when = new Date(0);
  const parsed = procedureGraphSchema.safeParse(
    graphWith({ when, count: Number.NaN, nested: { unset: undefined } }),
  );
  assert.ok(parsed.success);
  assert.equal(parsed.data.nodes[0].config.when, when);
  assert.ok(Number.isNaN(parsed.data.nodes[0].config.count));
});

void test("a node config holding a function is refused", () => {
  const parsed = procedureGraphSchema.safeParse(graphWith({ run: () => 1 }));
  assert.equal(parsed.success, false);
});

void test("an import refused names its cause: no procedure, a step kind missing here, or a graph of another shape", () => {
  const {
    exportedSchema,
    importErrorOf,
  } = require("../dist/routes/procedureSchemas.js");
  const graph = { nodes: [], triggerEdges: [], dataEdges: [] };
  const node = { id: "a", kind: "wat", config: {}, position: { x: 0, y: 0 } };
  const port = { name: "in", kind: "wat", direction: "in" };
  const badPort = { ...node, kind: "group", ports: [port] };
  /** @param {unknown} raw */
  const errorOf = (raw) =>
    importErrorOf(raw, exportedSchema.safeParse(raw).error.issues).message;
  const IMPORT = "$dms_automation.importProcedure";
  assert.deepEqual(
    [
      errorOf({ graph }),
      errorOf({ name: "x" }),
      errorOf({ name: "x", graph: { ...graph, nodes: [node] } }),
      errorOf({ name: "x", graph: { nodes: 3 } }),
      ...[[], null, "text", 3].map(errorOf),
      errorOf({ name: "x", graph: { ...graph, nodes: [badPort] } }),
    ],
    [
      `${IMPORT}.notProcedure`,
      `${IMPORT}.notProcedure`,
      `${IMPORT}.unknownKind`,
      `${IMPORT}.invalidGraph`,
      ...Array.from({ length: 4 }, () => `${IMPORT}.notProcedure`),
      `${IMPORT}.invalidGraph`,
    ],
  );
});

void test("an import whose name or description is out of bounds blames them, not its graph", () => {
  const {
    exportedSchema,
    importErrorOf,
  } = require("../dist/routes/procedureSchemas.js");
  const graph = { nodes: [], triggerEdges: [], dataEdges: [] };
  /** @param {unknown} raw */
  const errorOf = (raw) =>
    importErrorOf(raw, exportedSchema.safeParse(raw).error.issues).message;
  for (const details of [
    { name: " " },
    { name: "x".repeat(201) },
    { name: "x", description: null },
  ]) {
    assert.equal(
      errorOf({ ...details, graph }),
      "$dms_automation.importProcedure.invalidDetails",
    );
  }
  assert.equal(
    errorOf({ name: " ", graph: { nodes: 3 } }),
    "$dms_automation.importProcedure.invalidGraph",
  );
});

void test("an import whose group node has no ports is refused by name, and saves no draft", async () => {
  Schema.list = () =>
    new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);
  let saved = 0;
  ProcedureModel.prototype.named = async () => [];
  ProcedureModel.prototype.insert = async () => {
    saved += 1;
    return ["p1"];
  };
  subscriptions.onProcedureChange = async () => {};
  const group = {
    id: "g",
    kind: "group",
    label: "Notify",
    config: {},
    position: { x: 0, y: 0 },
    subgraph: { nodes: [], triggerEdges: [], dataEdges: [] },
  };
  const json = JSON.stringify({
    name: "x",
    graph: { nodes: [group], triggerEdges: [], dataEdges: [] },
  });

  await assert.rejects(
    new ProceduresController().importJson(undefined, { json }),
    (err) => {
      assert.ok(isPropertyBag(err));
      assert.equal(err.status, 400);
      assert.deepEqual(JSON.parse(String(err.body)), {
        field: "json",
        message: "$dms_automation.importProcedure.groupNoPorts",
        params: { group: "Notify" },
      });
      return true;
    },
  );
  assert.equal(saved, 0);
});
