const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { stubSchema } = require("./helpers/schema.cjs");

stubSchema();

const {
  AutomationTemplateModel,
} = require("../dist/db/models/automation_template.model.js");
const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { templateCache } = require("../dist/runtime/templateCacheState.js");
const { TemplatesController } = require("../dist/routes/templates.js");
const { isGroupNode, parseGraph } = require("../dist/types/graph.js");
const { isPropertyBag, isString } = require("../dist/types/guards.js");

/** @typedef {import("../dist/types/graph.js").ProcedureGraph} ProcedureGraph */
/** @typedef {import("../dist/types/graph.js").GraphNode} GraphNode */
/** @typedef {import("../dist/types/graph.js").GroupNode} GroupNode */
/** @typedef {{ _id: string, name: string, description: string, icon: string, ports: [], subgraph: ProcedureGraph, created_at: Date, updated_at: Date }} TemplateFixture */
/** @typedef {{ _id: string, name: string, graph: string, version: number, revision: number, enabled: boolean, updated_at?: Date }} ProcedureFixture */

/** @type {Map<string, TemplateFixture>} */
const templates = new Map();
/** @type {Map<string, ProcedureFixture>} */
const procedures = new Map();
let dropUpdates = false;

AutomationTemplateModel.prototype.listAll = async () =>
  [...templates.values()].map((t) => structuredClone(t));
/** @param {string} id */
AutomationTemplateModel.prototype.getById = async (id) =>
  structuredClone(templates.get(id));
/**
 * @param {string} id
 * @param {Partial<TemplateFixture>} patch
 */
AutomationTemplateModel.prototype.updateById = async (id, patch) => {
  const existing = templates.get(id);
  if (!existing) return undefined;
  const updated = { ...existing, ...patch };
  templates.set(id, updated);
  return structuredClone(updated);
};
/** @param {string} id */
AutomationTemplateModel.prototype.delete = async (id) =>
  templates.delete(id) ? 1 : 0;
ProcedureModel.prototype.rows = async () =>
  [...procedures.values()].map((p) => ({ ...p }));
/** @param {string[]} ids */
ProcedureModel.prototype.byIds = async (ids) =>
  [...procedures.values()].filter(({ _id }) => ids.includes(_id));
/** @param {string} id */
ProcedureModel.prototype.get = async (id) => {
  const p = procedures.get(id);
  return p ? { ...p } : undefined;
};
/**
 * @param {string} id
 * @param {Partial<ProcedureFixture>} patch
 */
ProcedureModel.prototype.update = async (id, patch) => {
  if (dropUpdates) return 0;
  const existing = procedures.get(id);
  if (!existing) return 0;
  procedures.set(id, { ...existing, ...patch });
  return 1;
};

for (const hook of [
  "onTemplateChange",
  "onTemplateDelete",
  "onProcedureChange",
]) {
  subscriptions[hook] = async () => {};
}

/**
 * @param {string} id
 * @param {string} kind
 * @param {Partial<GroupNode>} [extra]
 * @returns {GraphNode}
 */
const node = (id, kind, extra = {}) => ({
  id,
  kind,
  config: {},
  position: { x: 0, y: 0 },
  ...extra,
});
/**
 * @param {...GraphNode} nodes
 * @returns {ProcedureGraph}
 */
const graph = (...nodes) => ({ nodes, triggerEdges: [], dataEdges: [] });
/**
 * @param {string} id
 * @param {string} templateId
 * @param {string} [label]
 */
const instance = (id, templateId, label) => {
  /** @type {Partial<GroupNode>} */
  const extra = { templateId, ports: [] };
  if (label !== undefined) extra.label = label;
  return node(id, "group", extra);
};
/**
 * @param {string} id
 * @param {ProcedureGraph} subgraph
 */
const group = (id, subgraph) => node(id, "group", { ports: [], subgraph });

beforeEach(() => {
  dropUpdates = false;
  templates.clear();
  procedures.clear();
  templateCache.clear();
  const now = new Date("2026-01-01T00:00:00.000Z");
  /** @type {TemplateFixture} */
  const tplA = {
    _id: "A",
    name: "Notify",
    description: "",
    icon: "",
    ports: [],
    subgraph: graph(node("log", "action")),
    created_at: now,
    updated_at: now,
  };
  templates.set("A", tplA);
  templateCache.set("A", structuredClone(tplA));
  procedures.set("P", {
    _id: "P",
    name: "Proc P",
    version: 3,
    revision: 7,
    enabled: false,
    graph: JSON.stringify(
      graph(
        instance("root", "A", "Custom label"),
        group("g1", graph(group("g2", graph(instance("deep", "A"))))),
      ),
    ),
  });
});

/**
 * @param {ProcedureGraph} g
 * @param {number} index
 * @returns {GroupNode}
 */
function groupAt(g, index) {
  const n = g.nodes[index];
  assert.ok(isGroupNode(n));
  return n;
}

/**
 * @param {ProcedureGraph} g
 * @param {number} index
 * @returns {ProcedureGraph}
 */
function innerOf(g, index) {
  const { subgraph } = groupAt(g, index);
  assert.ok(subgraph);
  return subgraph;
}

void test("force-deleting a template forks every procedure usage through the real procedure update path", async () => {
  const result = await new TemplatesController().remove({}, "A", "1");
  assert.deepEqual(result, { _id: "A", forked: 2 });
  assert.equal(templates.has("A"), false);

  const stored = procedures.get("P");
  assert.ok(stored);
  assert.ok(stored.version > 3, `version bumped: ${stored.version}`);
  assert.ok(stored.revision > 7, `revision bumped: ${stored.revision}`);
  assert.ok(stored.updated_at instanceof Date);

  const parsed = parseGraph(stored.graph);
  const root = groupAt(parsed, 0);
  assert.equal(root.templateId, undefined);
  assert.equal(root.label, "Custom label");
  assert.deepEqual(root.subgraph, graph(node("log", "action")));

  const deep = groupAt(innerOf(innerOf(parsed, 1), 0), 0);
  assert.equal(deep.templateId, undefined);
  assert.equal(deep.label, "Notify");
  assert.deepEqual(deep.subgraph, graph(node("log", "action")));
});

void test("force-delete returns 409 fork-incomplete and keeps the template when procedure updates do not persist", async () => {
  dropUpdates = true;
  await assert.rejects(new TemplatesController().remove({}, "A", "1"), (e) => {
    assert.ok(isPropertyBag(e));
    assert.equal(e.status, 409);
    assert.ok(isString(e.body));
    /** @type {unknown} */
    const body = JSON.parse(e.body);
    assert.ok(isPropertyBag(body));
    assert.equal(body.code, "fork-incomplete");
    return true;
  });
  assert.equal(templates.has("A"), true);
});
