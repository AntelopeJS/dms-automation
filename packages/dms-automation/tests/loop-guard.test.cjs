const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const {
  ProcedureRunModel,
} = require("../dist/db/models/procedure_run.model.js");
const {
  AutomationTemplateModel,
} = require("../dist/db/models/automation_template.model.js");
const { TypeSwitchModel } = require("../dist/db/models/type_switch.model.js");
const { registry } = require("../dist/runtime/registry.js");
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { MAX_RUNS_PER_LOOP } = require("../dist/runtime/runCause.js");

/** @typedef {import("../dist/db/tables/procedure_run.table.js").ProcedureRun} ProcedureRun */
/** @typedef {Partial<ProcedureRun> & { _id: string }} RunRow */

const EVENT = "shop.event";
const WRITE = "shop.write";

/**
 * A procedure that answers the event of `listen` by writing to `write`: the
 * write fires the event of `write` from inside the step, as a module's own
 * event does when a procedure's action changes its data.
 *
 * @param {string} listen
 * @param {string} write
 */
const answering = (listen, write) =>
  JSON.stringify({
    nodes: [
      {
        id: "on",
        kind: "trigger",
        typeId: EVENT,
        config: { channel: listen },
        position: { x: 0, y: 0 },
      },
      {
        id: "write",
        kind: "action",
        typeId: WRITE,
        config: { channel: write },
        position: { x: 200, y: 0 },
      },
    ],
    triggerEdges: [{ id: "e", from: { node: "on" }, to: { node: "write" } }],
    dataEdges: [],
  });

const procedures = [
  {
    _id: "orders",
    name: "Orders",
    enabled: true,
    graph: answering("order", "stock"),
    revision: 1,
    version: 1,
  },
  {
    _id: "stock",
    name: "Stock",
    enabled: true,
    graph: answering("stock", "order"),
    revision: 1,
    version: 1,
  },
];

/** A procedure whose step runs it again, as an action calling `RunProcedure`. */
const selfRunning = {
  _id: "recount",
  name: "Recount",
  enabled: false,
  graph: answering("never", "run:recount"),
  revision: 1,
  version: 1,
};

ProcedureModel.prototype.listEnabled = async () =>
  procedures.map((p) => ({ ...p }));
/** @param {string} id */
ProcedureModel.prototype.get = async (id) =>
  [...procedures, selfRunning].find((p) => p._id === id);
ProcedureModel.prototype.update = async () => 1;
Object.assign(AutomationTemplateModel.prototype, { listAll: async () => [] });
Object.assign(TypeSwitchModel.prototype, { getAll: async () => [] });

/** @type {RunRow[]} */
const runs = [];
/** @param {Partial<ProcedureRun>} row */
ProcedureRunModel.prototype.insert = async (row) => {
  const _id = `run-${runs.length + 1}`;
  runs.push({ ...row, _id });
  return [_id];
};

/** @type {Map<string, Set<(payload: unknown) => void>>} */
const listeners = new Map();

/** @param {string} channel */
function fire(channel) {
  for (const emit of listeners.get(channel) ?? []) emit({ channel });
}

registry.addTrigger(EVENT, {
  id: EVENT,
  name: "Shop event",
  description: "Fires on a write to its channel",
  icon: "i-lucide-zap",
  configSchema: {
    type: "object",
    properties: { channel: { type: "string" } },
  },
  outputSchema: { type: "object" },
  cluster: "replicated",
  /**
   * @param {{ channel: string }} config
   * @param {(payload: unknown) => void} emit
   */
  async activate(config, emit) {
    const set = listeners.get(config.channel) ?? new Set();
    set.add(emit);
    listeners.set(config.channel, set);
    return { channel: config.channel, emit };
  },
  /** @param {{ channel: string, emit: (payload: unknown) => void }} handle */
  async deactivate(handle) {
    listeners.get(handle.channel)?.delete(handle.emit);
  },
});

registry.addAction(WRITE, {
  id: WRITE,
  name: "Write",
  description: "Writes to a channel of another module",
  icon: "i-lucide-pen",
  inputSchema: {
    type: "object",
    properties: { channel: { type: "string" } },
  },
  outputSchema: { type: "object" },
  /** @param {{ channel: string }} input */
  async execute(input) {
    await new Promise((resolve) => setImmediate(resolve));
    const [, procedureId] = /^run:(.+)$/.exec(input.channel) ?? [];
    if (procedureId) await subscriptions.runNow(procedureId, {}, "on");
    else fire(input.channel);
    return {};
  },
});

/** Wait until no run was stored for a while, or fail past `capMs`. */
async function settled(capMs = 2_000) {
  const started = Date.now();
  let seen = -1;
  while (seen !== runs.length) {
    seen = runs.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (Date.now() - started > capMs) {
      assert.fail(`runs kept starting: ${runs.length} stored`);
    }
  }
}

void test("two procedures that trigger each other through a write stop after a bounded number of runs", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  await subscriptions.hydrate();
  assert.equal(listeners.get("order")?.size, 1);

  fire("order");
  await settled();

  const byProcedure = (id) => runs.filter((r) => r.procedureId === id);
  assert.equal(byProcedure("orders").length, MAX_RUNS_PER_LOOP);
  assert.equal(byProcedure("stock").length, MAX_RUNS_PER_LOOP);

  const [first, ...caused] = runs;
  assert.equal(first.procedureId, "orders");
  assert.equal(first.causedBy, undefined);
  for (const run of caused) {
    assert.equal(
      run.causedBy?.procedureId,
      run.procedureId === "orders" ? "stock" : "orders",
    );
    assert.match(run.causedBy?.runId ?? "", /\S/);
  }

  const stopped = runs.flatMap((r) =>
    (r.logs?.entries ?? [])
      .filter((e) => e.level === "warn" && /loop stopped/i.test(e.message))
      .map((e) => ({ run: r, entry: e })),
  );
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].run.procedureId, "stock");
  assert.equal(stopped[0].entry.nodeId, "write");
  assert.match(stopped[0].entry.message, /Orders/);
});

void test("an event fired outside any run starts an uncaused run", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  runs.length = 0;
  await subscriptions.hydrate();

  fire("stock");
  await settled();

  assert.equal(runs[0].procedureId, "stock");
  assert.equal(runs[0].causedBy, undefined);
  assert.equal(runs.length, 2 * MAX_RUNS_PER_LOOP);
});

void test("a procedure whose step runs it again stops, and the refused step fails", async () => {
  runs.length = 0;

  await subscriptions.runNow("recount", {}, "on");

  assert.equal(runs.length, MAX_RUNS_PER_LOOP);
  const [deepest] = runs;
  assert.equal(deepest.status, "failed");
  assert.match(deepest.errorMessage ?? "", /loop stopped/);
  assert.equal(deepest.failedNodeId, "write");
  assert.deepEqual(
    runs.map((r) => r.status),
    ["failed", "ok", "ok"],
  );
});
