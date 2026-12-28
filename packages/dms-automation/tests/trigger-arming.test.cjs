const assert = require("node:assert/strict");
const { mock, test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { Logging } = require("@antelopejs/interface-core/logging");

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
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { internal } = require("../dist/implementations/dms-automation/index.js");

/** @type {{ typeId: string, config: object }[]} One procedure per trigger. */
let stored = [];
/** @type {string[]} The procedure of each run, named after its trigger type. */
const runs = [];

ProcedureModel.prototype.listEnabled = async () =>
  stored.map(({ typeId, config }) => ({
    _id: typeId,
    name: typeId,
    enabled: true,
    graph: JSON.stringify({
      nodes: [
        {
          id: "start",
          kind: "trigger",
          typeId,
          config,
          position: { x: 0, y: 0 },
        },
      ],
      triggerEdges: [],
      dataEdges: [],
    }),
    revision: 1,
    version: 1,
  }));
ProcedureModel.prototype.update = async () => 1;
Object.assign(AutomationTemplateModel.prototype, { listAll: async () => [] });
Object.assign(TypeSwitchModel.prototype, { getAll: async () => [] });
/** @param {{ procedureId: string }} row */
ProcedureRunModel.prototype.insert = async ({ procedureId }) => {
  runs.push(procedureId);
};

/**
 * Registers a replicated trigger type until the test ends, and stores a
 * procedure it starts.
 * @param {import("node:test").TestContext} t
 * @param {string} id
 * @param {object} definition
 * @param {object} [config]
 */
function triggerType(t, id, definition, config = {}) {
  internal.RegisterTriggerType.register(id, {
    id,
    name: id,
    description: "",
    icon: "i-lucide-zap",
    configSchema: { type: "object" },
    outputSchema: { type: "object" },
    cluster: "replicated",
    async deactivate() {},
    ...definition,
  });
  stored.push({ typeId: id, config });
  t.after(async () => {
    stored = [];
    runs.length = 0;
    internal.RegisterTriggerType.unregister(id);
    await subscriptions._deactivateAll();
  });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

void test("a trigger arms with the defaults of its schema under its stored settings", async (t) => {
  const armed = [];
  triggerType(
    t,
    "example.poll",
    {
      configSchema: {
        type: "object",
        properties: {
          everyMs: { type: "number", default: 60_000 },
          url: { type: "string", default: "https://example.com" },
        },
      },
      /** @param {object} config */
      async activate(config) {
        armed.push(config);
      },
    },
    { url: "https://example.com/feed" },
  );

  await subscriptions.hydrate();

  assert.deepEqual(armed, [
    { everyMs: 60_000, url: "https://example.com/feed" },
  ]);
});

void test("a trigger armed first starts its procedure while another one still arms", async (t) => {
  /** @type {PromiseWithResolvers<void>} */
  const slow = Promise.withResolvers();
  t.after(() => slow.resolve());
  /** @type {((payload: unknown) => void) | undefined} */
  let call;
  triggerType(t, "support.hook", {
    /** @param {object} _config @param {(payload: unknown) => void} emit */
    async activate(_config, emit) {
      call = emit;
    },
  });
  triggerType(t, "support.queue", { activate: () => slow.promise });

  const boot = subscriptions.hydrate();
  await settle();
  call?.({});
  await settle();

  assert.deepEqual(runs, ["support.hook"]);
  slow.resolve();
  await boot;
});

void test("a trigger that arms after its time limit is torn down", async (t) => {
  t.mock.method(Logging, "Error", () => {});
  /** @type {PromiseWithResolvers<void>} */
  const slow = Promise.withResolvers();
  const held = new Set();
  let activations = 0;
  triggerType(t, "support.queue", {
    async activate() {
      const handle = ++activations;
      if (handle === 1) await slow.promise;
      held.add(handle);
      return handle;
    },
    /** @param {number} handle */
    async deactivate(handle) {
      held.delete(handle);
    },
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const boot = subscriptions.hydrate();
  while (activations === 0)
    await new Promise((resolve) => setImmediate(resolve));
  mock.timers.tick(10_000);
  await boot;
  mock.timers.reset();
  assert.equal(
    subscriptions.activationErrorOf("support.queue"),
    "[dms-automation] activate support.queue for support.queue#start timed out after 10000ms",
  );

  slow.resolve();
  await subscriptions.onProcedureChange();

  assert.deepEqual([...held], [2], "only the trigger of the retry is held");
  assert.equal(subscriptions.activationErrorOf("support.queue"), undefined);
});
