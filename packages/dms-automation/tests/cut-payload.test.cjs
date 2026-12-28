const assert = require("node:assert/strict");
const { after, beforeEach, test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const { holdRuns } = require("./helpers/event-store.cjs");
const {
  listRuns,
  matchOf,
  readProceduresOnce,
} = require("../dist/data/runs-query.js");
const { RunsTableAPI } = require("../dist/data/runs-table.js");
const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const { procedureRuns } = require("../dist/db/models/procedure_run.model.js");
const { RunsController } = require("../dist/routes/runs.js");
const {
  MAX_TRIGGER_PAYLOAD_BYTES,
  configureRedaction,
  serializeTriggerPayload,
} = require("../dist/runtime/boundRunLog.js");
const { UNCHECKED_TEXT } = require("../dist/runtime/cutPayload.js");
const { isDataRecord, parseJsonText } = require("../dist/types/dataValue.js");

/** @typedef {import("@antelopejs/interface-dms-automation").JsonObject} JsonObject */

ProcedureModel.prototype.get = async () => undefined;
ProcedureModel.prototype.named = async () => [];

const VALUE = "value-abcdef";
const ERROR = `partner refused ${VALUE}`;
const BODY = "x".repeat(MAX_TRIGGER_PAYLOAD_BYTES);

/**
 * A webhook's payload, its fields in the order the trigger gives them.
 * @param {JsonObject} [fields]
 */
const webhook = (fields) => ({
  method: "POST",
  headers: { "x-partner": VALUE },
  query: {},
  body: BODY,
  params: {},
  ...fields,
});

/** @param {string | undefined} json */
function recordOf(json) {
  const value = parseJsonText(json ?? "");
  assert.ok(isDataRecord(value));
  return value;
}

/**
 * A cut payload as releases before the marker named what it kept stored it.
 * @param {JsonObject} payload
 */
function storedBefore(payload) {
  const { clearNames: _names, ...marker } = recordOf(
    serializeTriggerPayload(payload),
  );
  return JSON.stringify(marker);
}

/** @param {string} type @param {unknown} value */
const described = (type, value) => ({ type, value });

let seq = 0;
/**
 * @param {string} message
 * @param {object} [extra]
 */
const entry = (message, extra) => ({
  fireId: "f0",
  ts: seq,
  seq: seq++,
  level: "info",
  source: "exec",
  message,
  ...extra,
});

/** A Retry that gave up, a data node, a Log, a Switch, then the failure. */
const LOGS = {
  fires: [
    {
      id: "f0",
      parentFireId: null,
      sourceNodeId: "t",
      port: null,
      ts: 0,
      seq: 0,
    },
  ],
  entries: [
    entry("run started"),
    entry("executing", { nodeId: "again", nodeKind: "retry" }),
    entry(`attempt 1/1 failed: ${VALUE}`, {
      source: "log",
      nodeId: "again",
      nodeKind: "retry",
    }),
    entry("executed", {
      nodeId: "again",
      nodeKind: "retry",
      value: {
        durationMs: 7,
        inputs: {},
        output: described("object", { error: VALUE, attempt: 0 }),
      },
    }),
    entry("evaluated object.get", {
      nodeId: "get",
      nodeKind: "data",
      value: {
        inputs: { obj: described("object", { [VALUE]: 1 }) },
        output: { result: described("string", VALUE) },
      },
    }),
    entry("executing", { nodeId: "pick", nodeKind: "switch" }),
    entry("branch: refund", {
      source: "log",
      nodeId: "pick",
      nodeKind: "switch",
    }),
    entry("executed", {
      nodeId: "pick",
      nodeKind: "switch",
      value: { durationMs: 1, inputs: { value: described("string", VALUE) } },
    }),
    entry("executing", { nodeId: "log", nodeKind: "action" }),
    entry(VALUE, {
      source: "log",
      nodeId: "log",
      nodeKind: "action",
      value: { sent: VALUE },
    }),
    entry(ERROR, {
      level: "error",
      nodeId: "log",
      nodeKind: "action",
      value: { durationMs: 3, inputs: { message: described("string", VALUE) } },
    }),
  ],
};

/**
 * @param {string} triggerPayload
 * @param {string} [_id]
 */
const failedRun = (triggerPayload, _id = "cut") => ({
  _id,
  procedureId: "p1",
  procedureName: "Sync",
  startedAt: new Date("2026-12-01T10:00:00Z"),
  endedAt: new Date("2026-12-01T10:01:00Z"),
  durationMs: 60_000,
  status: "failed",
  kind: "run",
  triggerNodeId: "t",
  failedNodeId: "log",
  triggerPayload,
  errorMessage: ERROR,
  logs: LOGS,
});

/** Every text the run list, the figures and the run's own page serve. */
async function served() {
  const controller = new RunsController();
  const [listed] = await procedureRuns.listByProcedure("p1", 0, 1);
  const [figure] = await procedureRuns.newestForStats({ from: new Date(0) }, 1);
  /** @type {unknown} */
  const row = Object.create(RunsTableAPI.prototype, {
    table: { value: await procedureRuns.get("cut") },
  });
  assert.ok(row instanceof RunsTableAPI);
  return {
    errors: [listed?.errorMessage, figure?.errorMessage, row.errorText],
    page: await controller.getOne({}, "cut"),
    log: await controller.logs({}, "cut"),
  };
}

beforeEach(() => configureRedaction([]));
after(() => configureRedaction([]));

for (const [name, payload] of Object.entries({
  "its headers whole in the preview": storedBefore(webhook()),
  "its query cut from the preview": storedBefore(
    webhook({ query: { q: "y".repeat(5000), "x-partner": VALUE } }),
  ),
  "a query parameter named body before the credential": storedBefore(
    webhook({ headers: {}, query: { a: "1", body: "b", "x-partner": VALUE } }),
  ),
  "no headers in sight, as another trigger's": storedBefore({
    rows: BODY,
    headers: { "x-partner": VALUE },
  }),
  "the names it kept in clear": serializeTriggerPayload({
    rows: BODY,
    headers: { "x-partner": VALUE },
  }),
})) {
  void test(`a cut payload stored before its name was sensitive, with ${name}, hides what the run quotes`, async () => {
    configureRedaction(["x-partner"]);
    await holdRuns([failedRun(payload)]);

    const { errors, page, log } = await served();

    assert.deepEqual(errors, [UNCHECKED_TEXT, UNCHECKED_TEXT, UNCHECKED_TEXT]);
    assert.equal(page.errorMessage, UNCHECKED_TEXT);
    assert.doesNotMatch(JSON.stringify([page, log]), new RegExp(VALUE));
    assert.equal(page.payloadKept, false);
    assert.equal(
      recordOf(page.triggerPayload).originalBytes,
      recordOf(payload).originalBytes,
    );
  });
}

void test("a run that hides what it quotes still tells its steps, their timing and their branches", async () => {
  const payload = storedBefore(webhook());
  await holdRuns([failedRun(payload)]);
  /** @param {Awaited<ReturnType<typeof served>>} run */
  const outline = ({ page, log }) => ({
    status: page.status,
    steps: page.trace.steps.map((step) => [
      step.nodeId,
      step.status,
      step.startMs,
      step.durationMs,
      step.branch,
      Object.keys(step.inputs ?? {}),
    ]),
    engine: log.entries
      .map((e) => e.message)
      .filter((m) => /^(run started|execut|evaluated|branch)/.test(m)),
  });
  const before = outline(await served());

  configureRedaction(["x-partner"]);
  const hidden = outline(await served());

  assert.deepEqual(hidden, before);
  assert.deepEqual(before.engine.length, 8);
  assert.ok(before.steps.some(([, , , , branch]) => branch === "exhausted"));
});

for (const [name, payload] of Object.entries({
  "an earlier release": storedBefore,
  "this release": serializeTriggerPayload,
})) {
  void test(`a cut payload ${name} stored with every sensitive name masked hides nothing`, async () => {
    configureRedaction(["x-partner"]);
    const stored = payload(webhook());
    configureRedaction(["x-partner", "x-other"]);
    await holdRuns([failedRun(stored)]);

    const { errors, page, log } = await served();

    assert.deepEqual(errors, [ERROR, ERROR, ERROR]);
    assert.equal(page.triggerPayload, stored);
    assert.deepEqual(log, LOGS);
  });
}

void test("no search guesses the error a run hides, and it finds the same error of another run", async () => {
  await holdRuns([
    failedRun(storedBefore(webhook())),
    failedRun(serializeTriggerPayload({ headers: {} }), "small"),
  ]);
  configureRedaction(["x-partner"]);
  for (const filters of [
    { search: "refused value" },
    { filters: { errorText: ["refused value", "is"] } },
  ]) {
    const match = await matchOf(filters, readProceduresOnce());
    const found = await (await listRuns(match, {}, ["status"])).read(0, 10);
    assert.deepEqual(
      found.map(({ _id }) => _id),
      ["small"],
    );
  }
});
