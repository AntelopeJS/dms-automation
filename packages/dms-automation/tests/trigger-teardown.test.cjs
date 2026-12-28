const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Logging } = require("@antelopejs/interface-core/logging");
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
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { internal } = require("../dist/implementations/dms-automation/index.js");

const TYPE_ID = "support.ticket-opened";

const stored = { enabled: true, queue: "a" };
/** @type {string[]} The payload of each run: its trigger's queue. */
const runs = [];

ProcedureModel.prototype.listEnabled = async () =>
  stored.enabled
    ? [
        {
          _id: "P1",
          name: "One",
          enabled: true,
          graph: JSON.stringify({
            nodes: [
              {
                id: "start",
                kind: "trigger",
                typeId: TYPE_ID,
                config: { queue: stored.queue },
                position: { x: 0, y: 0 },
              },
            ],
            triggerEdges: [],
            dataEdges: [],
          }),
          revision: 1,
          version: 1,
        },
      ]
    : [];
ProcedureModel.prototype.update = async () => 1;
Object.assign(AutomationTemplateModel.prototype, { listAll: async () => [] });
Object.assign(TypeSwitchModel.prototype, { getAll: async () => [] });
/** @param {{ triggerPayload: string }} row */
ProcedureRunModel.prototype.insert = async ({ triggerPayload }) => {
  runs.push(triggerPayload);
};

/** A trigger type whose teardown can fail, and whose armed handles all fire. */
const type = {
  id: TYPE_ID,
  name: "Ticket opened",
  description: "",
  icon: "i-lucide-ticket",
  configSchema: { type: "object" },
  outputSchema: { type: "object" },
  cluster: "replicated",
  failing: false,
  /** @type {Map<symbol, () => void>} */
  armed: new Map(),
  /**
   * @param {{ queue: string }} config
   * @param {(payload: unknown) => void} emit
   */
  async activate({ queue }, emit) {
    const handle = Symbol(queue);
    type.armed.set(handle, () => emit(queue));
    return handle;
  },
  /** @param {symbol} handle */
  async deactivate(handle) {
    if (type.failing) throw new Error("the queue is unreachable");
    type.armed.delete(handle);
  },
};

/** Fires every armed handle; the payloads of the runs this started. */
async function fire() {
  runs.length = 0;
  for (const emit of type.armed.values()) emit();
  await new Promise((resolve) => setTimeout(resolve, 30));
  return [...runs];
}

/** @param {Partial<typeof stored>} change */
async function save(change) {
  Object.assign(stored, change);
  await subscriptions.onProcedureChange();
}

void test("a trigger whose teardown failed starts no run while its procedure does not want it", async (t) => {
  t.mock.method(Logging, "Error", () => {});
  internal.RegisterTriggerType.register(TYPE_ID, type);
  t.after(async () => {
    type.failing = false;
    internal.RegisterTriggerType.unregister(TYPE_ID);
    await subscriptions._deactivateAll();
  });
  await subscriptions.hydrate();
  assert.deepEqual(await fire(), ['"a"']);

  type.failing = true;
  await save({ enabled: false });
  assert.equal(type.armed.size, 1, "the trigger is still up");
  assert.deepEqual(await fire(), [], "a disabled procedure does not run");
  await save({ enabled: true });
  assert.deepEqual(await fire(), ['"a"'], "enabled again, it runs");

  await save({ queue: "b" });
  assert.deepEqual(await fire(), [], "the former settings start nothing");
  assert.match(subscriptions.activationErrorOf("P1") ?? "", /released/);
  await save({ queue: "a" });
  assert.equal(subscriptions.activationErrorOf("P1"), undefined);
  assert.deepEqual(await fire(), ['"a"'], "until they are set again");

  await save({ queue: "b" });
  type.failing = false;
  await save({});
  assert.equal(type.armed.size, 1, "the former trigger is torn down");
  assert.deepEqual(await fire(), ['"b"']);
});

void test("a teardown that never settles gives up after 10 seconds, and the next change tries it again", async (t) => {
  t.mock.method(Logging, "Error", () => {});
  const deactivate = t.mock.method(
    type,
    "deactivate",
    () => new Promise(() => {}),
    { times: 1 },
  );
  stored.enabled = true;
  internal.RegisterTriggerType.register(TYPE_ID, type);
  t.after(async () => {
    internal.RegisterTriggerType.unregister(TYPE_ID);
    await subscriptions._deactivateAll();
  });
  await subscriptions.hydrate();
  assert.equal(type.armed.size, 1);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let paused = false;
  const pause = save({ enabled: false }).then(() => {
    paused = true;
  });
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  while (deactivate.mock.callCount() === 0) await turn();
  t.mock.timers.tick(9_999);
  await turn();
  assert.equal(paused, false, "the teardown still has a millisecond");
  t.mock.timers.tick(1);
  await pause;
  t.mock.timers.reset();
  assert.equal(type.armed.size, 1, "the trigger is still up");

  await save({});
  assert.equal(type.armed.size, 0, "the next change tears it down");
});
