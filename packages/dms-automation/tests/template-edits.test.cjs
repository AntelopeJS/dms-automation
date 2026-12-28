const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const {
  AutomationTemplateModel,
} = require("../dist/db/models/automation_template.model.js");
const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const { TypeSwitchModel } = require("../dist/db/models/type_switch.model.js");
const { TemplatesController } = require("../dist/routes/templates.js");
const { graphIssues } = require("../dist/runtime/graphIssues.js");
const { parseGraph } = require("../dist/types/graph.js");

/** @typedef {import("../dist/types/graph.js").ProcedureGraph} ProcedureGraph */
/** @typedef {import("../dist/types/graph.js").GraphNode} GraphNode */
/** @typedef {import("../dist/types/graph.js").GroupPort} GroupPort */
/** @typedef {{ _id: string, name: string, ports: GroupPort[], subgraph: ProcedureGraph, updated_at: Date }} TemplateFixture */
/** @typedef {{ _id: string, name: string, enabled: boolean, version: number, revision: number, graph: string }} ProcedureFixture */

/** @type {Map<string, TemplateFixture>} */
const templates = new Map();
/** @type {Map<string, ProcedureFixture>} */
const procedures = new Map();

/**
 * @param {string} id
 * @param {Partial<ProcedureFixture>} patch
 */
async function patchProcedure(id, patch) {
  const row = procedures.get(id);
  assert.ok(row);
  procedures.set(id, { ...row, ...patch });
  return 1;
}

ProcedureModel.prototype.rows = async () => [...procedures.values()];
ProcedureModel.prototype.listEnabled = async () => [];
/** @param {string} id */
ProcedureModel.prototype.get = async (id) => procedures.get(id);
/** @param {string[]} ids */
ProcedureModel.prototype.byIds = async (ids) =>
  [...procedures.values()].filter(({ _id }) => ids.includes(_id));
ProcedureModel.prototype.update = patchProcedure;
/**
 * @param {string} id
 * @param {number} revision
 * @param {Partial<ProcedureFixture>} patch
 */
const updateAtRevision = async (id, revision, patch) =>
  procedures.get(id)?.revision === revision &&
  (await patchProcedure(id, patch)) > 0;
ProcedureModel.prototype.updateAtRevision = updateAtRevision;
TypeSwitchModel.prototype.getAll = async () => [];
AutomationTemplateModel.prototype.listAll = async () => [...templates.values()];
/** @param {string} id */
AutomationTemplateModel.prototype.getById = async (id) => templates.get(id);
/**
 * @param {string} id
 * @param {Partial<TemplateFixture>} patch
 * @param {Date} [expected]
 */
AutomationTemplateModel.prototype.updateById = async (id, patch, expected) => {
  const row = templates.get(id);
  assert.ok(row);
  if (expected && expected.getTime() !== row.updated_at.getTime())
    return undefined;
  const updated_at = new Date(row.updated_at.getTime() + 1);
  templates.set(id, { ...row, ...patch, updated_at });
  return templates.get(id);
};

/**
 * @param {string} id
 * @param {string} kind
 * @param {object} [extra]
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
 * @param {string} name
 * @returns {GroupPort}
 */
const triggerIn = (name) => ({ name, kind: "trigger", direction: "in" });
/**
 * The graph of a template: one step behind the input named `port`.
 * @param {string} port
 * @param {GraphNode} [step]
 * @returns {ProcedureGraph}
 */
const entering = (
  port,
  step = node("log", "action", {
    typeId: "log.message",
    config: { message: "hello" },
  }),
) => ({
  nodes: [node("in", "groupInput"), step, node("out", "groupOutput")],
  triggerEdges: [
    { id: "e", from: { node: "in", branch: port }, to: { node: step.id } },
  ],
  dataEdges: [],
});
/** @param {string} templateId */
const instance = (templateId) =>
  node("group", "group", { templateId, ports: [triggerIn("main")] });
/**
 * @param {string} templateId
 * @returns {ProcedureGraph}
 */
const placing = (templateId) => ({
  nodes: [node("start", "trigger", { typeId: "manual" }), instance(templateId)],
  triggerEdges: [
    {
      id: "e",
      from: { node: "start" },
      to: { node: "group", branch: "main" },
    },
  ],
  dataEdges: [],
});

/**
 * @param {string} id
 * @param {string} templateId
 */
function holdProcedure(id, templateId) {
  procedures.set(id, {
    _id: id,
    name: id,
    enabled: true,
    version: 1,
    revision: 1,
    graph: JSON.stringify(placing(templateId)),
  });
}

/**
 * @param {string} id
 * @param {ProcedureGraph} subgraph
 */
function holdTemplate(id, subgraph) {
  templates.set(id, {
    _id: id,
    name: id,
    ports: [triggerIn("main")],
    subgraph,
    updated_at: new Date("2026-12-01T00:00:00Z"),
  });
}

const controller = new TemplatesController();
/** @type {Parameters<TemplatesController["update"]>[0]} */
const user = { _id: "ann", name: "Ann", email: "ann@example.com" };

/**
 * Saves the template "Notify", as it is but for `change`.
 * @param {object} [change]
 */
const save = (change = {}) =>
  controller.update(user, "Notify", {
    name: "Notify",
    ports: [triggerIn("main")],
    subgraph: entering("main"),
    ...change,
  });

beforeEach(() => {
  templates.clear();
  procedures.clear();
  holdTemplate("Notify", entering("main"));
  holdTemplate("Wrapper", entering("main", instance("Notify")));
  holdProcedure("direct", "Notify");
  holdProcedure("through Wrapper", "Wrapper");
});

void test("removing a port a procedure is wired to turns the procedure off and says which port", async () => {
  holdProcedure("elsewhere", "Other");
  holdTemplate("Other", entering("main"));

  await save({ ports: [triggerIn("start")], subgraph: entering("start") });

  assert.deepEqual(
    [...procedures.values()].map((p) => [p._id, p.enabled]),
    [
      ["direct", false],
      ["through Wrapper", false],
      ["elsewhere", true],
    ],
  );
  for (const id of ["direct", "through Wrapper"]) {
    const graph = parseGraph(procedures.get(id)?.graph ?? "");
    const gone = graphIssues(graph, { templates }).find(
      (issue) => issue.code === "templatePortGone",
    );
    assert.deepEqual(
      [gone?.severity, gone?.nodeId, gone?.params],
      ["error", "group", { port: "main" }],
    );
  }
});

void test("a procedure saved while a template edit breaks it is turned off, its save kept", async () => {
  /** @type {typeof updateAtRevision} */
  ProcedureModel.prototype.updateAtRevision = async (...args) => {
    ProcedureModel.prototype.updateAtRevision = updateAtRevision;
    await patchProcedure("direct", { name: "saved meanwhile", revision: 2 });
    return await updateAtRevision(...args);
  };

  await save({ ports: [triggerIn("start")], subgraph: entering("start") });

  const saved = procedures.get("direct");
  assert.deepEqual(
    [saved?.name, saved?.enabled, saved?.revision],
    ["saved meanwhile", false, 3],
  );
});

void test("a wire a run can do without leaves the procedure on", async () => {
  const graph = placing("Notify");
  procedures.set("direct", {
    _id: "direct",
    name: "direct",
    enabled: true,
    version: 1,
    revision: 1,
    graph: JSON.stringify({
      ...graph,
      dataEdges: [
        {
          id: "d",
          from: { node: "start", port: "payload" },
          to: { node: "group", field: "gone" },
        },
      ],
    }),
  });

  await save({ ports: [] });

  assert.equal(procedures.get("direct")?.enabled, true);
});

void test("a template graph without its input or its output is refused", async () => {
  const { nodes } = entering("main");
  for (const missing of ["groupInput", "groupOutput"]) {
    await assert.rejects(
      save({
        subgraph: {
          nodes: nodes.filter(({ kind }) => kind !== missing),
          triggerEdges: [],
          dataEdges: [],
        },
      }),
      { status: 400 },
    );
  }
  assert.deepEqual(templates.get("Notify")?.subgraph, entering("main"));
});

void test("a save made on an older read of the template is refused, one that names no read is not", async () => {
  const read = templates.get("Notify")?.updated_at.toISOString();
  const edited = entering(
    "main",
    node("log", "action", { typeId: "log.message", config: { message: "2" } }),
  );
  await save({ subgraph: edited, expectedUpdatedAt: read });

  await assert.rejects(save({ name: "Renamed", expectedUpdatedAt: read }), {
    status: 409,
  });
  assert.equal(templates.get("Notify")?.name, "Notify");
  assert.deepEqual(templates.get("Notify")?.subgraph, edited);

  await save({ name: "Renamed" });
  assert.equal(templates.get("Notify")?.name, "Renamed");
});

void test("only an edit of what a template runs raises the version of the procedures it reaches", async () => {
  await save();
  const versions = () => [...procedures.values()].map((p) => p.version);
  const [direct = 0, nested = 0] = versions();

  await save({ name: "Notify the team", description: "Sends a note" });
  assert.deepEqual(versions(), [direct, nested]);

  await save({
    subgraph: entering(
      "main",
      node("log", "action", {
        typeId: "log.message",
        config: { message: "2" },
      }),
    ),
  });
  assert.deepEqual(versions(), [direct + 1, nested + 1]);
});

void test("a save reads the templates once to refuse a cycle or a taken name", async (t) => {
  const read = t.mock.method(AutomationTemplateModel.prototype, "listAll");
  const write = t.mock.method(AutomationTemplateModel.prototype, "updateById");
  const body = { ports: [triggerIn("main")], subgraph: entering("main") };
  const refusals = [
    {
      write: () => save({ subgraph: entering("main", instance("Wrapper")) }),
      refusal: {
        status: 400,
        body: /"cycle":\["Notify","Wrapper","Notify"\]/,
      },
    },
    { write: () => save({ name: "wrapper" }), refusal: { status: 409 } },
    {
      write: () => controller.create(user, { ...body, name: "NOTIFY" }),
      refusal: { status: 409 },
    },
  ];
  for (const refused of refusals) {
    read.mock.resetCalls();
    await assert.rejects(refused.write(), refused.refusal);
    assert.equal(read.mock.callCount(), 1);
  }
  assert.equal(write.mock.callCount(), 0);
});
