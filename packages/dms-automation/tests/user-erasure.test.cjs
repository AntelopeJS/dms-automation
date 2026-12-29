const assert = require("node:assert/strict");
const { test } = require("node:test");
const { setTimeout: pause } = require("node:timers/promises");
const { Schema } = require("@antelopejs/interface-database");
const { Hook, ExecuteHooks } = require("@antelopejs/interface-dms");
const redis = require("@antelopejs/interface-redis");
const {
  delayReads,
  holdRuns,
  readableRuns,
  untilReadable,
} = require("./helpers/event-store.cjs");

Schema.list = () =>
  new Map([
    [
      "dms_automation",
      {
        instance: () => ({
          table: () => ({
            filter: () => ({ update: () => ({ run: async () => 0 }) }),
          }),
        }),
      },
    ],
  ]);

const bus = require("../dist/cluster/bus.js");
require("../dist/runtime/builtins");
const { procedureRuns } = require("../dist/db/models/procedure_run.model.js");
const { findRun, shareRun } = require("../dist/runtime/recentRuns.js");
const { registry } = require("../dist/runtime/registry.js");
const { executeProcedure } = require("../dist/runtime/runProcedure.js");
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { startUserErasure } = require("../dist/runtime/userErasure.js");

/**
 * @param {string} _id
 * @param {{
 *   triggerPayload?: string;
 *   errorMessage?: string;
 *   log?: { message: string; value?: import("../dist/types/dataValue.js").DataValue };
 * }} fields
 * @returns {import("./helpers/event-store.cjs").StoredRun}
 */
const run = (_id, { triggerPayload = "{}", errorMessage, log }) => ({
  _id,
  startedAt: new Date("2026-12-01T00:00:00Z"),
  triggerPayload,
  errorMessage,
  logs: log && {
    fires: [],
    entries: [
      { fireId: "f0", ts: 0, seq: 1, level: "info", source: "log", ...log },
    ],
  },
});

void test("deleting a member erases the runs naming their id or email and keeps the others, a run naming them only in a log entry included", async () => {
  await holdRuns([
    run("a", { triggerPayload: '{"userId":"u-1"}' }),
    run("b", { errorMessage: "mail to Ann@Example.com failed" }),
    run("c", { triggerPayload: '{"userId":"u-2"}' }),
    run("d", { log: { message: "sent to ANN@example.com" } }),
    run("f", {
      log: { message: "result", value: { to: ["x", { id: "U-1" }] } },
    }),
    run("g", { log: { message: "result", value: { to: "bob" } } }),
    run("e", { log: { message: "sent to bob@example.com" } }),
  ]);
  startUserErasure();
  await ExecuteHooks(Hook.USER_DELETED, {
    userId: "u-1",
    email: "ann@example.com",
    tenantIds: [],
    reason: "self",
  });
  assert.deepEqual((await readableRuns()).map((r) => r._id).sort(), [
    "c",
    "e",
    "g",
  ]);
});

void test("deleting a member keeps the runs naming an address that only contains theirs", async () => {
  const inPayload = (/** @type {string} */ text) => ({
    triggerPayload: JSON.stringify({ body: text }),
  });
  await holdRuns([
    run("quoted", inPayload("x@corp.test")),
    run("on its own line", inPayload("Hello\nx@corp.test\nBye")),
    run("ending a sentence", { errorMessage: "No answer from X@corp.test." }),
    run("in a link", { log: { message: "mailto:x@corp.test?subject=1" } }),
    run("max", inPayload("max@corp.test")),
    run("first.x", { errorMessage: "mail to first.x@corp.test failed" }),
    run("tag+x", {
      log: { message: "sent", value: { to: "tag+x@corp.test" } },
    }),
    run("longer domain", inPayload("x@corp.test.example")),
    run("hyphenated domain", inPayload("x@corp.test-lab.example")),
    run("o'x", inPayload("o'x@corp.test")),
    run("in quotes", inPayload("sent to 'x@corp.test'")),
  ]);
  startUserErasure();
  await ExecuteHooks(Hook.USER_DELETED, {
    userId: "u-9",
    email: "x@corp.test",
    tenantIds: [],
    reason: "self",
  });
  assert.deepEqual((await readableRuns()).map((r) => r._id).sort(), [
    "first.x",
    "hyphenated domain",
    "longer domain",
    "max",
    "o'x",
    "tag+x",
  ]);
});

/** What the step of each run in progress waits for. */
let gate = Promise.withResolvers();
registry.addAction("test.wait", {
  id: "test.wait",
  name: "Wait",
  description: "",
  inputSchema: { type: "object" },
  outputSchema: { type: "object" },
  execute: async () => {
    await gate.promise;
    return {};
  },
});

/**
 * Starts a run that stays in progress until the gate opens.
 *
 * @param {string} email The address its payload names
 */
function startRun(email) {
  const at = { config: {}, position: { x: 0, y: 0 } };
  return executeProcedure(
    {
      _id: "p1",
      name: "Wait",
      description: "",
      enabled: true,
      graph: "{}",
      version: 1,
      revision: 1,
      created_at: new Date(0),
      updated_at: new Date(0),
    },
    {
      nodes: [
        { id: "t", kind: "trigger", typeId: "manual", ...at },
        { id: "a", kind: "action", typeId: "test.wait", ...at },
      ],
      triggerEdges: [{ id: "e", from: { node: "t" }, to: { node: "a" } }],
      dataEdges: [],
    },
    { triggerNodeId: "t", payload: { email } },
    { kind: "run" },
  );
}

/** @param {import("../dist/db/tables/procedure_run.table.js").ProcedureRun} ended */
async function untilStored(ended) {
  while (!(await procedureRuns.isReadable(ended))) await pause(2);
}

/**
 * Starts the bus on a Redis in memory.
 *
 * @returns {Promise<Map<string, string>>} The texts it keeps, by key
 */
async function startBus() {
  /** @type {Map<string, string>} */
  const texts = new Map();
  const listener = {
    on() {},
    async subscribe() {},
    async unsubscribe() {},
    async quit() {},
  };
  void redis.internal.UnsetClient();
  redis.internal.SetClient({
    duplicate: () => listener,
    async publish() {},
    /** @param {string} key @param {string} text */
    async set(key, text) {
      texts.set(key, text);
    },
    /** @param {string} key */
    async get(key) {
      return texts.get(key) ?? null;
    },
    /** @param {string} key */
    async del(key) {
      texts.delete(key);
    },
  });
  await bus.start(
    () => {},
    () => {},
  );
  return texts;
}

/** The ways an instance learns that Ann's account was deleted. */
const DELETIONS = {
  here: () =>
    ExecuteHooks(Hook.USER_DELETED, {
      userId: "u-1",
      email: "ann@example.com",
      tenantIds: [],
      reason: "self",
    }),
  "on another instance": () =>
    subscriptions.onBusMessage({
      kind: "member-deleted",
      identifiers: ["u-1", "ann@example.com"],
      origin: "another-instance",
    }),
};

for (const [where, deleteAnn] of Object.entries(DELETIONS)) {
  void test(`a run in progress when a member is deleted ${where} is not stored when it names them, however late it ends`, async (t) => {
    await holdRuns([]);
    startUserErasure();
    gate = Promise.withResolvers();
    const inProgress = [startRun("ann@example.com"), startRun("bob@corp.test")];
    await deleteAnn();
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 3 * 86_400_000 });
    gate.resolve(undefined);
    const [ofAnn, ofBob] = await Promise.all(inProgress);
    await untilStored(ofBob);

    const again = await startRun("ann@example.com");
    await untilStored(again);

    const stored = (await readableRuns()).map((r) => r._id);
    assert.ok(!stored.includes(ofAnn._id));
    assert.deepEqual(stored.sort(), [ofBob._id, again._id].sort());
  });

  void test(`a run that just ended is not found once a member it names is deleted ${where}, before the store returns it`, async (t) => {
    await holdRuns([]);
    startUserErasure();
    delayReads(300);
    t.after(() => delayReads(0));
    gate = Promise.withResolvers();
    gate.resolve(undefined);
    const ofAnn = await startRun("ann@example.com");
    const ofBob = await startRun("bob@corp.test");
    assert.ok(await findRun(ofAnn._id));

    await deleteAnn();

    assert.equal(await findRun(ofAnn._id), undefined);
    assert.ok(await findRun(ofBob._id));
    await untilReadable(2);
  });

  void test(`Redis keeps no copy of a run that names a member deleted ${where}, shared before the deletion or ended after it`, async (t) => {
    await holdRuns([]);
    startUserErasure();
    delayReads(300);
    t.after(() => delayReads(0));
    const texts = await startBus();
    t.after(() => bus.close());
    gate = Promise.withResolvers();
    gate.resolve(undefined);
    for (const email of ["ann@example.com", "bob@corp.test"]) {
      await shareRun(await startRun(email));
    }
    gate = Promise.withResolvers();
    const inProgress = startRun("ann@example.com");
    assert.equal(texts.size, 2);

    await deleteAnn();
    gate.resolve(undefined);
    await shareRun(await inProgress);

    const kept = [...texts.values()];
    assert.equal(kept.length, 1);
    assert.match(kept.join(), /bob@corp\.test/);
    await untilReadable(2);
  });
}
