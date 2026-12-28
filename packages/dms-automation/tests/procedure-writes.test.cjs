const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { ImplementInterface } = require("@antelopejs/interface-core");
const { Schema } = require("@antelopejs/interface-database");
const { PublishMessage } = require("@antelopejs/interface-dms");
const redis = require("@antelopejs/interface-redis");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const bus = require("../dist/cluster/bus.js");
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
const { declareProcedure } = require("../dist/runtime/declaredProcedures.js");
const { registry } = require("../dist/runtime/registry.js");
const { subscriptions } = require("../dist/runtime/subscriptions.js");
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
/** @param {StoredProcedure} row */
ProcedureModel.prototype.insert = async (row) => {
  const _id = row._id ?? `draft-${procedures.size}`;
  procedures.set(_id, { ...row, _id });
  return [_id];
};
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

/**
 * Arms one enabled procedure per id until the test ends.
 * @param {import("node:test").TestContext} t
 * @param {string[]} ids
 */
async function armProcedures(t, ids) {
  /** @type {Set<string>} The procedures whose trigger is armed. */
  const armed = new Set();
  const typeId = "example.watch";
  registry.addTrigger(typeId, {
    id: typeId,
    name: typeId,
    description: "",
    icon: "i-lucide-zap",
    configSchema: { type: "object" },
    outputSchema: { type: "object" },
    cluster: "replicated",
    /** @param {{ of: string }} config */
    async activate({ of }) {
      armed.add(of);
      return of;
    },
    /** @param {string} of */
    async deactivate(of) {
      armed.delete(of);
    },
  });
  for (const id of ids) {
    const watch = { ...start, typeId, config: { of: id } };
    procedures.set(id, {
      _id: id,
      name: id,
      enabled: true,
      graph: JSON.stringify({ ...RUNNABLE, nodes: [watch] }),
      version: 1,
      revision: 1,
    });
  }
  const reads = t.mock.method(
    ProcedureModel.prototype,
    "listEnabled",
    async () => [...procedures.values()].filter((row) => row.enabled),
  );
  t.after(async () => {
    await subscriptions._deactivateAll();
    registry.removeTrigger(typeId);
  });
  await subscriptions.hydrate();
  assert.deepEqual([...armed], ids);
  reads.mock.resetCalls();
  return { armed, reads, reconciles: () => reads.mock.callCount() };
}

/**
 * Joins a cluster until the test ends.
 * @param {import("node:test").TestContext} t
 * @returns {Promise<unknown[]>} The kind of each message sent to the peers.
 */
async function joinCluster(t) {
  /** @type {unknown[]} */
  const sent = [];
  const subscriber = {
    on() {},
    async subscribe() {},
    async unsubscribe() {},
    async quit() {},
  };
  redis.internal.SetClient({
    duplicate: () => subscriber,
    /** @param {string} _channel @param {string} message */
    async publish(_channel, message) {
      sent.push(JSON.parse(message).kind);
    },
  });
  t.after(async () => {
    await bus.close();
    void redis.internal.UnsetClient();
  });
  await bus.start(
    () => {},
    () => {},
  );
  return sent;
}

/**
 * A save of the armed procedure "P" that leaves it paused.
 * @param {number} expectedRevision
 */
const savePaused = (expectedRevision) =>
  save(expectedRevision, {
    graph: parseGraph(procedures.get("P")?.graph ?? ""),
  });

/** @param {string[]} id */
const deleteFromList = (id) =>
  ProceduresTableAPI.prototype.delete.call({}, {}, { id });

/** @param {string} procedureId */
const deletion = (procedureId) => [
  "automation.procedures",
  "deleted",
  { procedureId },
];

void test("deleting several procedures disarms them all in one reconcile, and announces each", async (t) => {
  const { armed, reconciles } = await armProcedures(t, ["A", "B", "C", "D"]);

  await deleteFromList(["A", "B", "C"]);

  assert.equal(reconciles(), 1);
  assert.deepEqual([...armed], ["D"]);
  assert.deepEqual(published, ["A", "B", "C"].map(deletion));
});

void test("a delete that fails halfway still disarms and announces the procedures already deleted", async (t) => {
  const { armed } = await armProcedures(t, ["A", "B", "C"]);
  /** @param {string} id */
  const failOnB = async (id) => {
    if (id === "B") throw new Error("connection closed");
    return Number(procedures.delete(id));
  };
  t.mock.method(ProcedureModel.prototype, "delete", failOnB);

  await assert.rejects(deleteFromList(["A", "B", "C"]), /connection closed/);

  assert.deepEqual([...armed], ["B", "C"]);
  assert.deepEqual(published, [deletion("A")]);
});

void test("a save that pauses a procedure disarms it everywhere, and the next save of the paused procedure reconciles nothing", async (t) => {
  const { armed, reconciles } = await armProcedures(t, ["P"]);
  const sent = await joinCluster(t);

  await savePaused(1);
  assert.deepEqual([...armed], []);
  assert.equal(reconciles(), 1);
  assert.deepEqual(sent, ["procedure"]);

  await savePaused(2);
  assert.equal(reconciles(), 1);
  assert.deepEqual(sent, ["procedure"]);
  const updated = ["automation.procedures", "updated", { procedureId: "P" }];
  assert.deepEqual(published, [updated, updated]);
});

void test("a paused procedure left armed by a failed reconcile is disarmed by the next save", async (t) => {
  const { armed, reads } = await armProcedures(t, ["P"]);
  reads.mock.mockImplementationOnce(async () => {
    throw new Error("connection reset");
  });
  await assert.rejects(savePaused(1), /connection reset/);
  assert.equal(procedures.get("P")?.enabled, false);
  assert.deepEqual([...armed], ["P"]);

  await savePaused(2);

  assert.deepEqual([...armed], []);
});

void test("only a procedure created enabled reconciles the cluster", async (t) => {
  const { reconciles } = await armProcedures(t, []);
  const sent = await joinCluster(t);
  /** @param {string} id @param {boolean} enabled */
  const declare = (id, enabled) =>
    declareProcedure({ id, name: id, graph: RUNNABLE, enabled });

  await controller.createFromStarter(ann, { name: "New", trigger: "manual" });
  await declare("off", false);
  assert.equal(reconciles(), 0);
  assert.deepEqual(sent, []);
  assert.deepEqual(
    published.map(([, type]) => type),
    ["created", "created"],
  );

  await declare("on", true);
  assert.equal(reconciles(), 1);
  assert.deepEqual(sent, ["procedure"]);
});
