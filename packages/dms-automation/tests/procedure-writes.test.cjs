const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { ImplementInterface } = require("@antelopejs/interface-core");
const { Schema } = require("@antelopejs/interface-database");
const { PublishMessage } = require("@antelopejs/interface-dms");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const {
  AutomationTemplateModel,
} = require("../dist/db/models/automation_template.model.js");
const { TypeSwitchModel } = require("../dist/db/models/type_switch.model.js");
const { ProceduresTableAPI } = require("../dist/data/procedures-table.js");
const { ProceduresController } = require("../dist/routes/procedures.js");
const {
  builtinActions,
  builtinTriggers,
} = require("../dist/runtime/builtins/index.js");
const { registry } = require("../dist/runtime/registry.js");
const { parseGraph } = require("../dist/types/graph.js");

for (const type of builtinTriggers) registry.addTrigger(type.id, type);
for (const type of builtinActions) registry.addAction(type.id, type);

/** @typedef {import("../dist/db/tables/procedure.table.js").Procedure} Procedure */
/** @typedef {Pick<Procedure, "_id" | "name" | "enabled" | "graph" | "version" | "revision"> & Partial<Procedure>} StoredProcedure */

/** @type {Map<string, StoredProcedure>} */
const procedures = new Map();
/** @type {unknown[][]} */
const published = [];
/** What someone else writes just before the next write reaches the table. */
let writeBefore = async () => {};

ProcedureModel.prototype.named = async () => [...procedures.values()];
ProcedureModel.prototype.listEnabled = async () => [];
ProcedureModel.prototype.byIds = async () => [];
ProcedureModel.prototype.rows = async () => [...procedures.values()];
/** @param {string} id */
ProcedureModel.prototype.get = async (id) =>
  structuredClone(procedures.get(id));
/** @param {string} id */
ProcedureModel.prototype.delete = async (id) => Number(procedures.delete(id));
/**
 * @param {string} id
 * @param {Partial<Procedure>} patch
 */
ProcedureModel.prototype.update = async (id, patch) => {
  await otherWrite();
  const row = procedures.get(id);
  assert.ok(row);
  procedures.set(id, { ...row, ...patch });
  return 1;
};
/**
 * @param {string} id
 * @param {number} revision
 * @param {Partial<Procedure>} patch
 */
ProcedureModel.prototype.updateAtRevision = async (id, revision, patch) => {
  await otherWrite();
  const row = procedures.get(id);
  if (row?.revision !== revision) return false;
  procedures.set(id, { ...row, ...patch });
  return true;
};
TypeSwitchModel.prototype.getAll = async () => [];
AutomationTemplateModel.prototype.listAll = async () => [];
void ImplementInterface(
  { PublishMessage },
  {
    PublishMessage:
      /**
       * @param {string} topic
       * @param {string} type
       * @param {{ payload?: unknown }} [options]
       */
      async (topic, type, options) => {
        published.push([topic, type, options?.payload]);
      },
  },
);

async function otherWrite() {
  const write = writeBefore;
  writeBefore = async () => {};
  await write();
}

const position = { x: 0, y: 0 };
const start = {
  id: "start",
  kind: "trigger",
  typeId: "manual",
  config: {},
  position,
};
const RUNNABLE = { nodes: [start], triggerEdges: [], dataEdges: [] };
const WITHOUT_TRIGGER = { nodes: [], triggerEdges: [], dataEdges: [] };

const controller = new ProceduresController();
/** @type {Parameters<ProceduresController["setEnabled"]>[0]} */
const ann = { _id: "ann", name: "Ann", email: "ann@example.com" };

/**
 * The builder's save of the procedure, made on `expectedRevision`.
 * @param {number} expectedRevision
 * @param {object} [change]
 */
const save = (expectedRevision, change = {}) =>
  controller.update(ann, "P", {
    name: "P",
    enabled: false,
    graph: RUNNABLE,
    expectedRevision,
    ...change,
  });

/** @param {boolean} enabled */
const hold = (enabled) =>
  procedures.set("P", {
    _id: "P",
    name: "P",
    enabled,
    graph: JSON.stringify(RUNNABLE),
    version: 1,
    revision: 5,
  });

beforeEach(() => {
  procedures.clear();
  published.length = 0;
});

void test("a resume checks the graph saved while it was on its way", async () => {
  hold(false);
  writeBefore = async () => {
    await save(5, { graph: WITHOUT_TRIGGER });
  };

  await assert.rejects(controller.setEnabled(ann, "P", { enabled: true }), {
    status: 400,
  });

  const stored = procedures.get("P");
  assert.equal(stored?.enabled, false);
  assert.deepEqual(parseGraph(stored?.graph ?? "").nodes, []);
});

void test("a pause that lands after a save keeps an open builder from turning the procedure on again", async () => {
  hold(true);
  let saved = { revision: 0 };
  writeBefore = async () => {
    saved = await save(5, { enabled: true, name: "Renamed" });
  };

  await controller.setEnabled(ann, "P", { enabled: false });

  await assert.rejects(save(saved.revision, { enabled: true }), {
    status: 409,
  });
  assert.equal(procedures.get("P")?.enabled, false);
  assert.equal(procedures.get("P")?.name, "Renamed");
});

void test("a procedure deleted from the list refreshes the pages that show it", async () => {
  hold(false);
  await ProceduresTableAPI.prototype.delete.call({}, {}, { id: "P" });

  assert.equal(procedures.size, 0);
  assert.deepEqual(published, [
    ["automation.procedures", "deleted", { procedureId: "P" }],
  ]);
});
