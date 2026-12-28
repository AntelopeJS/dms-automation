const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const { holdRuns, memory } = require("./helpers/event-store.cjs");
const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const { newestOfEach } = require("../dist/db/models/last_runs.model.js");
const { procedureRuns } = require("../dist/db/models/procedure_run.model.js");
const { RunsController } = require("../dist/routes/runs.js");
const { configureRedaction } = require("../dist/runtime/boundRunLog.js");

ProcedureModel.prototype.get = async () => undefined;
ProcedureModel.prototype.named = async () => [];

const PROCEDURE = "p1";
const SHOWN = "partner refused [redacted]";

/**
 * A failed run whose error quotes a header the project named as a credential
 * only later.
 *
 * @param {string} _id
 * @param {number} hour
 */
const failedRun = (_id, hour) => ({
  _id,
  procedureId: PROCEDURE,
  procedureName: "Sync",
  startedAt: new Date(Date.UTC(2026, 11, 1, hour)),
  endedAt: new Date(Date.UTC(2026, 11, 1, hour, 1)),
  durationMs: 60_000,
  status: "failed",
  kind: "run",
  triggerNodeId: "t",
  triggerPayload: JSON.stringify({ headers: { "x-partner": `value-${_id}` } }),
  errorMessage: `partner refused value-${_id}`,
});

before(async () => {
  configureRedaction(["x-partner"]);
  await holdRuns([
    failedRun("first", 1),
    failedRun("shown", 2),
    failedRun("third", 3),
  ]);
});

after(() => configureRedaction([]));

void test("a trace words the errors of the previous and next runs as their own traces do", async () => {
  const controller = new RunsController();
  const { errorMessage, previous, next } = await controller.getOne({}, "shown");
  assert.deepEqual(
    [errorMessage, previous?.errorMessage, next?.errorMessage],
    [SHOWN, SHOWN, SHOWN],
  );
});

void test("the lists and figures word a run's error as its trace does", async () => {
  const from = new Date(0);
  const perProcedure = await procedureRuns.newestPerProcedure(
    { from },
    [PROCEDURE],
    2,
  );
  const reads = {
    list: await procedureRuns.listByProcedure(PROCEDURE, 0, 2),
    newest: await procedureRuns.newestForStats({ from }, 2),
    ofEach: [...(await newestOfEach({ from }, [PROCEDURE])).values()],
    perProcedure: perProcedure.get(PROCEDURE),
  };
  const errors = Object.entries(reads).map(([name, runs]) => [
    name,
    runs?.map((run) => `${run._id}: ${run.errorMessage}`),
  ]);
  const [third, shown] = ["third", "shown"].map((id) => `${id}: ${SHOWN}`);
  assert.deepEqual(Object.fromEntries(errors), {
    list: [third, shown],
    newest: [third, shown],
    ofEach: [third],
    perProcedure: [third, shown],
  });
});

void test("a failed run deleted before its payload is read shows no error text, and the others keep theirs", async (t) => {
  const read = memory.read.bind(memory);
  /** @type {typeof read} */
  const readThenDelete = async (selection, page) => {
    const found = await read(selection, page);
    await memory.purge({
      stream: "procedure_runs",
      filter: [{ field: "_id", op: "eq", value: "third" }],
    });
    return found;
  };
  t.mock.method(memory, "read", readThenDelete, { times: 1 });

  const runs = await procedureRuns.listByProcedure(PROCEDURE, 0, 2);

  assert.deepEqual(
    runs.map((run) => [run._id, run.status, run.errorMessage]),
    [
      ["third", "failed", "[error hidden: this run has been deleted]"],
      ["shown", "failed", SHOWN],
    ],
  );
});
