const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { GetProcedureOrigin } = require("@antelopejs/interface-dms-automation");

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
const {
  RunProcedure,
} = require("../dist/implementations/dms-automation/index.js");
const { markModuleStarted } = require("../dist/runtime/readiness.js");
const { registry } = require("../dist/runtime/registry.js");
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { MAX_RUNS_PER_LOOP } = require("../dist/runtime/runCause.js");

/** @typedef {import("../dist/db/tables/procedure_run.table.js").ProcedureRun} ProcedureRun */
/** @typedef {Partial<ProcedureRun> & { _id: string }} RunRow */

markModuleStarted();

const EVENT = "shop.event";
const WRITE = "shop.write";
const FEED = "shop.feed";
const PUSH = "shop.push";
const TIMER = "shop.timer";
const DEFER = "shop.defer";
const PROBE = "shop.probe";
const ARM = "shop.arm";

/**
 * A procedure that answers the event of `listen` by writing to `write`: the
 * write fires the event of `write` from inside the step, as a module's own
 * event does when a procedure's action changes its data.
 *
 * @param {string} listen
 * @param {string} write
 * @param {{ trigger?: string, action?: string }} [types]
 */
const answering = (listen, write, { trigger = EVENT, action = WRITE } = {}) =>
  JSON.stringify({
    nodes: [
      {
        id: "on",
        kind: "trigger",
        typeId: trigger,
        config: { channel: listen },
        position: { x: 0, y: 0 },
      },
      {
        id: "write",
        kind: "action",
        typeId: action,
        config: { channel: write },
        position: { x: 200, y: 0 },
      },
    ],
    triggerEdges: [{ id: "e", from: { node: "on" }, to: { node: "write" } }],
    dataEdges: [],
  });

/**
 * @param {string} id
 * @param {string} graph
 */
const procedure = (id, graph) => ({
  _id: id,
  name: `Procedure ${id}`,
  enabled: true,
  graph,
  revision: 1,
  version: 1,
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
const selfRunning = procedure("recount", answering("never", "run:recount"));

/** Two procedures answering each other through a change feed. */
const feedPair = [
  procedure(
    "orders-feed",
    answering("order", "stock", { trigger: FEED, action: PUSH }),
  ),
  procedure(
    "stock-feed",
    answering("stock", "order", { trigger: FEED, action: PUSH }),
  ),
];

/** A procedure that answers its own timer's tick with the next one. */
const timerLoop = [
  procedure(
    "ticker",
    answering("tick", "tick", { trigger: TIMER, action: DEFER }),
  ),
];

/** A procedure a feed starts, whose step starts nothing. */
const audit = [
  procedure("audit", answering("audit", "nowhere", { trigger: FEED })),
];

/** A procedure whose step starts the one that probes. */
const probing = [
  procedure("relay", answering("relay", "probe-in")),
  procedure("probe", answering("probe-in", "unused", { action: PROBE })),
];

/** A procedure a step enables, whose feed then watches person writes. */
const watcher = procedure(
  "watcher",
  answering("person", "nowhere", { trigger: FEED }),
);

/** A procedure whose step enables the watcher, as a module declaring one. */
const arming = [
  procedure("arming", answering("arm", "unused", { action: ARM })),
];

const everything = [
  ...procedures,
  selfRunning,
  ...feedPair,
  ...timerLoop,
  ...audit,
  ...probing,
  watcher,
  ...arming,
];

/** What the next `hydrate` arms. */
let enabled = procedures;

ProcedureModel.prototype.listEnabled = async () =>
  enabled.map((p) => ({ ...p }));
/** @param {string} id */
ProcedureModel.prototype.get = async (id) =>
  everything.find((p) => p._id === id);
ProcedureModel.prototype.update = async () => 1;
Object.assign(AutomationTemplateModel.prototype, { listAll: async () => [] });
Object.assign(TypeSwitchModel.prototype, { getAll: async () => [] });

/** @type {RunRow[]} */
const runs = [];
/** @type {Set<() => void>} */
const runWaiters = new Set();
/** @param {Partial<ProcedureRun>} row */
ProcedureRunModel.prototype.insert = async (row) => {
  const _id = `run-${runs.length + 1}`;
  runs.push({ ...row, _id });
  for (const waiter of runWaiters) waiter();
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
    if (procedureId) await RunProcedure(procedureId, { payload: {} });
    else fire(input.channel);
    return {};
  },
});

/**
 * @typedef {import("@antelopejs/interface-dms-automation").ProcedureOrigin} ProcedureOrigin
 * @typedef {{ channel: string, origin: ProcedureOrigin | undefined }} Pending
 */

const channelSchema = {
  type: "object",
  properties: { channel: { type: "string" } },
};

/**
 * What a push or a defer was given, per channel, until its drain takes it.
 *
 * @type {Map<string, { items: Pending[], wake: (() => void) | undefined, closed: boolean }>}
 */
const queues = new Map();

/** @param {string} channel */
function queueOf(channel) {
  const queue = queues.get(channel) ?? {
    items: [],
    wake: undefined,
    closed: false,
  };
  queues.set(channel, queue);
  return queue;
}

/**
 * The origins the push and defer steps kept with a change.
 *
 * @type {Array<ProcedureOrigin | undefined>} */
const keptOrigins = [];

/** @param {string} channel */
function enqueueFromStep(channel) {
  const origin = GetProcedureOrigin();
  keptOrigins.push(origin);
  enqueue(channel, origin);
}

/**
 * @param {string} channel
 * @param {unknown} origin
 */
function enqueue(channel, origin) {
  const queue = queueOf(channel);
  queue.items.push({ channel, origin });
  queue.wake?.();
}

/**
 * What `GetProcedureOrigin` answered where the feed and the timer emit.
 *
 * @type {Array<ProcedureOrigin | undefined>} */
const seenWhereEmitted = [];

registry.addTrigger(FEED, {
  id: FEED,
  name: "Shop feed",
  description: "Emits what a write pushed, from a loop outside any step",
  icon: "i-lucide-rss",
  configSchema: channelSchema,
  outputSchema: { type: "object" },
  cluster: "replicated",
  /**
   * @param {{ channel: string }} config
   * @param {(payload: unknown, origin?: ProcedureOrigin) => void} emit
   */
  async activate(config, emit) {
    const queue = queueOf(config.channel);
    queue.closed = false;
    void (async () => {
      for (;;) {
        while (queue.items.length === 0 && !queue.closed) {
          await new Promise((resolve) => {
            queue.wake = resolve;
          });
        }
        const next = queue.items.shift();
        if (!next) return;
        seenWhereEmitted.push(GetProcedureOrigin());
        emit({ channel: next.channel }, next.origin);
      }
    })();
    return { queue };
  },
  /** @param {{ queue: { closed: boolean, wake: (() => void) | undefined } }} handle */
  async deactivate(handle) {
    handle.queue.closed = true;
    handle.queue.wake?.();
  },
});

registry.addAction(PUSH, {
  id: PUSH,
  name: "Push",
  description: "Pushes a change with the origin of the write that made it",
  icon: "i-lucide-pen",
  inputSchema: channelSchema,
  outputSchema: { type: "object" },
  /** @param {{ channel: string }} input */
  async execute(input) {
    await new Promise((resolve) => setImmediate(resolve));
    enqueueFromStep(input.channel);
    return {};
  },
});

registry.addTrigger(TIMER, {
  id: TIMER,
  name: "Shop timer",
  description: "Flushes what a write deferred, on a timer made at activation",
  icon: "i-lucide-timer",
  configSchema: channelSchema,
  outputSchema: { type: "object" },
  cluster: "replicated",
  /**
   * @param {{ channel: string }} config
   * @param {(payload: unknown, origin?: ProcedureOrigin) => void} emit
   */
  async activate(config, emit) {
    const queue = queueOf(config.channel);
    const timer = setInterval(() => {
      for (const pending of queue.items.splice(0)) {
        seenWhereEmitted.push(GetProcedureOrigin());
        emit({ channel: pending.channel }, pending.origin);
      }
    }, 10);
    return timer;
  },
  /** @param {NodeJS.Timeout} timer */
  async deactivate(timer) {
    clearInterval(timer);
  },
});

registry.addAction(DEFER, {
  id: DEFER,
  name: "Defer",
  description: "Keeps a change for the timer, with its origin",
  icon: "i-lucide-pen",
  inputSchema: channelSchema,
  outputSchema: { type: "object" },
  /** @param {{ channel: string }} input */
  async execute(input) {
    enqueueFromStep(input.channel);
    return {};
  },
});

/** @type {Array<{ ctxRunId: string, ctxName?: string, origin: ProcedureOrigin | undefined }>} */
const probed = [];

registry.addAction(PROBE, {
  id: PROBE,
  name: "Probe",
  description: "Records the origin a module would read in a step",
  icon: "i-lucide-search",
  inputSchema: channelSchema,
  outputSchema: { type: "object" },
  /**
   * @param {{ channel: string }} _input
   * @param {{ runId: string, procedureName?: string }} ctx
   */
  async execute(_input, ctx) {
    probed.push({
      ctxRunId: ctx.runId,
      ctxName: ctx.procedureName,
      origin: GetProcedureOrigin(),
    });
    return {};
  },
});

registry.addAction(ARM, {
  id: ARM,
  name: "Arm",
  description: "Enables the watcher, which arms its trigger from this step",
  icon: "i-lucide-power",
  inputSchema: channelSchema,
  outputSchema: { type: "object" },
  async execute() {
    enabled = [...enabled, watcher];
    await subscriptions.onProcedureChange("watcher");
    return {};
  },
});

/**
 * Wait until `count` runs are stored, then let the event loop drain so a run
 * past `count` would be stored before the caller asserts. Fails past `capMs`.
 *
 * @param {number} count
 */
async function runsStored(count, capMs = 10_000) {
  if (runs.length < count) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        runWaiters.delete(check);
        reject(new Error(`expected ${count} runs, ${runs.length} stored`));
      }, capMs);
      const check = () => {
        if (runs.length < count) return;
        clearTimeout(timer);
        runWaiters.delete(check);
        resolve(undefined);
      };
      runWaiters.add(check);
    });
  }
  for (let turn = 0; turn < 20; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(runs.length, count, `runs kept starting: ${runs.length} stored`);
}

void test("two procedures that trigger each other through a write stop after a bounded number of runs", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  await subscriptions.hydrate();
  assert.equal(listeners.get("order")?.size, 1);

  fire("order");
  await runsStored(2 * MAX_RUNS_PER_LOOP);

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
  await runsStored(2 * MAX_RUNS_PER_LOOP);

  assert.equal(runs[0].procedureId, "stock");
  assert.equal(runs[0].causedBy, undefined);
  assert.equal(runs.length, 2 * MAX_RUNS_PER_LOOP);
});

void test("a procedure whose step runs it again stops, and the refused step fails", async () => {
  runs.length = 0;

  await RunProcedure("recount", { payload: {} });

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

/**
 * @param {string} id
 * @returns {RunRow[]}
 */
const runsOf = (id) => runs.filter((r) => r.procedureId === id);

/** @param {RunRow} run */
function causeOf(run) {
  return runs.find((r) => r.contextRunId === run.causedBy?.runId);
}

void test("a step reads the run it executes as its origin, and nothing outside a step does", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  enabled = probing;
  runs.length = 0;
  probed.length = 0;
  await subscriptions.hydrate();

  assert.equal(GetProcedureOrigin(), undefined);
  fire("relay");
  await runsStored(2);

  const relay = runsOf("relay")[0];
  const probe = runsOf("probe")[0];
  assert.equal(probed.length, 1);
  assert.deepEqual(probed[0].origin, {
    procedureId: "probe",
    procedureName: "Procedure probe",
    runId: probed[0].ctxRunId,
    chain: ["relay"],
  });
  assert.equal(probed[0].ctxName, "Procedure probe");
  assert.equal(probe.contextRunId, probed[0].ctxRunId);
  assert.equal(probe.causedBy?.procedureId, "relay");
  assert.equal(probe.causedBy?.runId, relay.contextRunId);
  assert.equal(GetProcedureOrigin(), undefined);
});

void test("an emit outside any step, given the origin of the write, still stops a loop through a change feed", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  enabled = feedPair;
  runs.length = 0;
  seenWhereEmitted.length = 0;
  await subscriptions.hydrate();

  keptOrigins.length = 0;
  enqueue("order", undefined);
  await runsStored(2 * MAX_RUNS_PER_LOOP);

  assert.ok(keptOrigins.length > 0);
  assert.deepEqual(
    keptOrigins.map((origin) => origin?.procedureName),
    keptOrigins.map((origin) => `Procedure ${origin?.procedureId}`),
  );
  assert.ok(seenWhereEmitted.length > 0);
  assert.ok(seenWhereEmitted.every((origin) => origin === undefined));
  assert.equal(runsOf("orders-feed").length, MAX_RUNS_PER_LOOP);
  assert.equal(runsOf("stock-feed").length, MAX_RUNS_PER_LOOP);
  assert.equal(runs[0].causedBy, undefined);
  for (const run of runs.slice(1)) {
    const cause = causeOf(run);
    assert.equal(
      run.causedBy?.procedureId,
      run.procedureId === "orders-feed" ? "stock-feed" : "orders-feed",
    );
    assert.equal(cause?.procedureId, run.causedBy?.procedureId);
  }
});

void test("an emit outside any step, given the origin of the write, still stops a loop through a timer", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  enabled = timerLoop;
  runs.length = 0;
  seenWhereEmitted.length = 0;
  await subscriptions.hydrate();

  enqueue("tick", undefined);
  await runsStored(MAX_RUNS_PER_LOOP);

  assert.ok(seenWhereEmitted.every((origin) => origin === undefined));
  assert.equal(runs.length, MAX_RUNS_PER_LOOP);
  for (const run of runs.slice(1)) {
    assert.equal(run.causedBy?.procedureId, "ticker");
    assert.equal(causeOf(run)?.procedureId, "ticker");
  }
});

void test("an emit given an origin that is not one starts an uncaused run", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  enabled = audit;
  runs.length = 0;
  await subscriptions.hydrate();

  const malformed = [
    "run-1",
    { procedureId: "orders", runId: 7, chain: [] },
    { procedureId: "orders", runId: "r", chain: "orders" },
    { procedureId: "orders", runId: "r", chain: ["orders", 3] },
    { procedureId: "orders", runId: "r" },
  ];
  for (const origin of malformed) enqueue("audit", origin);
  await runsStored(malformed.length);

  assert.equal(runs.length, malformed.length);
  for (const run of runs) assert.equal(run.causedBy, undefined);
});

void test("an origin persisted without a procedure name still causes the run it is handed back for", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  enabled = audit;
  runs.length = 0;
  await subscriptions.hydrate();

  enqueue("audit", { procedureId: "orders", runId: "r", chain: [] });
  await runsStored(1);

  assert.equal(runs.length, 1);
  assert.equal(runs[0].causedBy?.procedureId, "orders");
  assert.equal(runs[0].causedBy?.runId, "r");
});

void test("a trigger a step arms starts uncaused runs for the events nothing caused", async (t) => {
  t.after(() => subscriptions._deactivateAll());
  enabled = arming;
  runs.length = 0;
  seenWhereEmitted.length = 0;
  await subscriptions.hydrate();

  fire("arm");
  await runsStored(1);
  assert.equal(runsOf("arming").length, 1);

  enqueue("person", undefined);
  await runsStored(2);

  assert.deepEqual(seenWhereEmitted, [undefined]);
  assert.equal(runsOf("watcher").length, 1);
  assert.equal(runsOf("watcher")[0].causedBy, undefined);
});
