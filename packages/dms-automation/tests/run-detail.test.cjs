const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const {
  delayReads,
  holdRuns,
  memory,
  readableRuns,
  readsOf,
  untilReadable,
} = require("./helpers/event-store.cjs");
const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const { lastPayloadOf } = require("../dist/routes/procedureRuns.js");
const { RunsController } = require("../dist/routes/runs.js");
const { storeRun } = require("../dist/runtime/runStore.js");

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

/** @type {Map<string, import("../dist/db/tables/procedure.table.js").Procedure>} */
const procedures = new Map();
ProcedureModel.prototype.get = async (/** @type {string} */ id) =>
  procedures.get(id);
ProcedureModel.prototype.named = async (ids) =>
  [...procedures.values()].filter((p) => !ids || ids.includes(p._id));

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
async function getOne(id) {
  await holdRuns([...runs.values()]);
  return await new RunsController().getOne({}, id);
}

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
  runs.delete("cause");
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

void test("a run that just ended opens, is linked as a cause and hands on its payload before the store returns it", async () => {
  runs.clear();
  storedRun("before", undefined, { triggerPayload: '{"n":1}' });
  await holdRuns([...runs.values()]);
  delayReads(500);
  storedRun("cause", undefined, {
    startedAt: new Date("2026-01-01T03:00:00Z"),
    triggerPayload: '{"n":2}',
    contextRunId: "ctx-now",
  });
  storedRun("effect", undefined, {
    procedureId: "p2",
    causedBy: { procedureId: "p1", runId: "ctx-now" },
  });
  storedRun("later", undefined, {
    startedAt: new Date("2026-01-01T04:00:00Z"),
    triggerNodeId: "t2",
  });
  storeRun(runs.get("cause"));
  storeRun(runs.get("later"));
  storeRun(runs.get("effect"));

  const effect = await new RunsController().getOne({}, "effect");
  const { last } = await lastPayloadOf("p1", "t1");
  assert.deepEqual(
    (await readableRuns()).map((run) => run._id),
    ["before"],
  );
  assert.equal(effect.causedBy.runId, "cause");
  assert.deepEqual(last.payload, { n: 2 });

  await untilReadable(4);
  delayReads(0);
});

void test("a run's detail reads its history and its cause while its procedure is still being read", async (t) => {
  runs.clear();
  storedRun("traced", undefined, {
    causedBy: { procedureId: "billing", runId: "ctx-gone" },
  });
  await holdRuns([...runs.values()]);
  /** @type {PromiseWithResolvers<undefined>} */
  const procedure = Promise.withResolvers();
  t.mock.method(ProcedureModel.prototype, "get", () => procedure.promise);
  const { mock } = t.mock.method(memory, "read");
  /** @param {string} name */
  const filteredBy = (name) =>
    mock.calls.some(({ arguments: [{ filter }] }) =>
      filter.some(({ field }) => field === name),
    );
  const reads = () => ({
    history: filteredBy("procedureId"),
    cause: filteredBy("contextRunId"),
  });

  const answer = new RunsController().getOne({}, "traced");
  for (let turn = 0; turn < 100; turn++) {
    const { history, cause } = reads();
    if (history && cause) break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  const whilePending = reads();
  procedure.resolve(undefined);
  await answer;
  assert.deepEqual(whilePending, { history: true, cause: true });
});

void test("the last payload is that of any of the 50 newest production runs, those of the same millisecond included, in a few reads", async () => {
  runs.clear();
  const procedureId = "p3";
  /** @type {(minute: number) => Date} */
  const at = (minute) => new Date(Date.UTC(2026, 0, 1, 0, minute));
  for (let i = 0; i < 47; i++) {
    storedRun(`failed-${i}`, undefined, {
      procedureId,
      startedAt: at(99 - i),
      status: "failed",
      errorMessage: "boom",
      triggerNodeId: "often",
    });
  }
  const newest = { procedureId, startedAt: at(100) };
  storedRun("a-tie", undefined, { ...newest, triggerNodeId: "tie" });
  storedRun("b-test", undefined, {
    ...newest,
    kind: "test",
    triggerNodeId: "tie",
  });
  storedRun("c-newest", undefined, { ...newest, triggerNodeId: "often" });
  storedRun("d-50th", undefined, {
    procedureId,
    startedAt: at(10),
    triggerNodeId: "seldom",
  });
  await holdRuns([...runs.values()]);

  for (const [triggerNodeId, runId] of [
    ["tie", "a-tie"],
    ["seldom", "d-50th"],
  ]) {
    const reads = await readsOf(async () => {
      const { last } = await lastPayloadOf(procedureId, triggerNodeId);
      assert.equal(last?.runId, runId);
    });
    assert.ok(reads <= 3, `${reads} reads`);
  }
});
