const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const {
  ProcedureRunModel,
} = require("../dist/db/models/procedure_run.model.js");
const { RunsController } = require("../dist/routes/runs.js");

/**
 * @typedef {Pick<
 *   import("../dist/db/tables/procedure_run.table.js").ProcedureRun,
 *   | "procedureId"
 *   | "procedureName"
 *   | "startedAt"
 *   | "status"
 *   | "kind"
 *   | "triggerNodeId"
 *   | "triggerPayload"
 *   | "triggerSummary"
 * > & Partial<
 *   Pick<
 *     import("../dist/db/tables/procedure_run.table.js").ProcedureRun,
 *     "causedBy" | "contextRunId"
 *   >
 * > & { _id: string }} StoredRun
 */

/** @type {Map<string, StoredRun>} */
const runs = new Map();
ProcedureRunModel.prototype.get = async (/** @type {string} */ id) =>
  runs.get(id);
ProcedureRunModel.prototype.newest = async () => undefined;
ProcedureRunModel.prototype.oldest = async () => undefined;
ProcedureRunModel.prototype.countHistory = async () => 0;
ProcedureRunModel.prototype.successTimings = async () => [];
ProcedureRunModel.prototype.findByContextRunId = async (
  /** @type {string} */ contextRunId,
) => {
  const found = [...runs.values()].find((r) => r.contextRunId === contextRunId);
  return found && { _id: found._id, procedureName: found.procedureName };
};

/** @type {Map<string, import("../dist/db/tables/procedure.table.js").Procedure>} */
const procedures = new Map();
ProcedureModel.prototype.get = async (/** @type {string} */ id) =>
  procedures.get(id);

/**
 * @param {string} id
 * @param {string} name
 */
const procedureNamed = (id, name) => ({
  _id: id,
  name,
  description: "",
  enabled: true,
  graph: "{}",
  version: 1,
  revision: 1,
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
});

/**
 * @param {string} id
 * @param {import("../dist/runtime/describe.js").TriggerSummary | undefined} triggerSummary
 * @param {Partial<StoredRun>} [more]
 */
function storedRun(id, triggerSummary, more = {}) {
  runs.set(id, {
    _id: id,
    procedureId: "p1",
    procedureName: "Nightly sync",
    startedAt: new Date("2026-01-01T02:00:00Z"),
    status: "ok",
    kind: "run",
    triggerNodeId: "t1",
    triggerPayload: "{}",
    triggerSummary,
    ...more,
  });
}

/** @param {string} id */
const getOne = (id) => new RunsController().getOne({}, id);

void test("a run's detail words its trigger: a schedule in the zone it fired in", async () => {
  storedRun("r1", {
    nodeId: "t1",
    typeId: "cron",
    typeName: "$dms_automation.types.cron.name",
    cron: "0 2 * * *",
    timeZone: "Europe/Brussels",
  });
  const run = await getOne("r1");
  assert.equal(run.trigger.cron, "0 2 * * *");
  assert.deepEqual(run.triggerText, {
    key: "dms_automation.cron.daily",
    params: { time: "02:00 (Europe/Brussels)" },
  });
});

void test("a run's detail words a webhook, a named trigger, and no trigger", async () => {
  storedRun("r2", {
    nodeId: "t1",
    typeId: "webhook",
    typeName: "Webhook",
    method: "PUT",
    path: "/hooks/in",
  });
  assert.equal((await getOne("r2")).triggerText, "PUT /hooks/in");
  storedRun("r3", { nodeId: "t1", typeId: "manual", typeName: "Manual" });
  assert.equal((await getOne("r3")).triggerText, "Manual");
  storedRun("r4", undefined);
  const untriggered = await getOne("r4");
  assert.equal(untriggered.trigger, null);
  assert.equal(untriggered.triggerText, "$dms_automation.trigger.none");
});

void test("a run's detail names the procedure that caused it and the stored id of that run, not the id its steps saw", async () => {
  procedures.set("billing", procedureNamed("billing", "Billing"));
  storedRun("cause", undefined, {
    procedureId: "billing",
    procedureName: "Billing, before a rename",
    contextRunId: "ctx-9",
  });
  storedRun("effect", undefined, {
    causedBy: { procedureId: "billing", runId: "ctx-9" },
  });

  assert.deepEqual((await getOne("effect")).causedBy, {
    procedureId: "billing",
    procedureName: "Billing",
    runId: "cause",
  });
});

void test("a run's detail still names a cause whose run is not stored, and links nothing", async () => {
  procedures.set("billing", procedureNamed("billing", "Billing"));
  storedRun("effect", undefined, {
    causedBy: { procedureId: "billing", runId: "ctx-gone" },
  });
  assert.deepEqual((await getOne("effect")).causedBy, {
    procedureId: "billing",
    procedureName: "Billing",
    runId: null,
  });

  procedures.delete("billing");
  storedRun("kept", undefined, {
    procedureId: "billing",
    procedureName: "Billing, as stored",
    contextRunId: "ctx-kept",
  });
  storedRun("effect", undefined, {
    causedBy: { procedureId: "billing", runId: "ctx-kept" },
  });
  assert.deepEqual((await getOne("effect")).causedBy, {
    procedureId: "billing",
    procedureName: "Billing, as stored",
    runId: "kept",
  });

  runs.delete("kept");
  assert.deepEqual((await getOne("effect")).causedBy, {
    procedureId: "billing",
    procedureName: null,
    runId: null,
  });
});

void test("a run nothing caused has no cause in its detail", async () => {
  storedRun("alone", undefined);
  assert.equal((await getOne("alone")).causedBy, null);
});
