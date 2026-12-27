const assert = require("node:assert/strict");
const { mock, test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const {
  AutomationTemplateModel,
} = require("../dist/db/models/automation_template.model.js");
const { TypeSwitchModel } = require("../dist/db/models/type_switch.model.js");
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { internal } = require("../dist/implementations/dms-automation/index.js");

const TYPE_ID = "support.ticket-opened";

/** @param {string} typeId */
const graphOn = (typeId) =>
  JSON.stringify({
    nodes: [
      {
        id: "start",
        kind: "trigger",
        typeId,
        config: {},
        position: { x: 0, y: 0 },
      },
    ],
    triggerEdges: [],
    dataEdges: [],
  });

/**
 * @typedef {Partial<import("../dist/db/tables/procedure.table.js").Procedure> &
 *   Pick<
 *     import("../dist/db/tables/procedure.table.js").Procedure,
 *     "_id" | "name" | "enabled" | "graph" | "revision" | "version"
 *   >} StoredProcedure
 */

/** @type {Map<string, StoredProcedure>} */
const procedures = new Map([
  [
    "P1",
    {
      _id: "P1",
      name: "One",
      enabled: true,
      graph: graphOn(TYPE_ID),
      revision: 1,
      version: 1,
    },
  ],
  [
    "P2",
    {
      _id: "P2",
      name: "Two",
      enabled: true,
      graph: graphOn(TYPE_ID),
      revision: 1,
      version: 1,
    },
  ],
]);

/** @type {Promise<unknown> | undefined} A read of the procedures waits on it. */
let readGate;

ProcedureModel.prototype.listEnabled = async () => {
  await readGate;
  return [...procedures.values()]
    .filter((p) => p.enabled)
    .map((p) => ({ ...p }));
};
ProcedureModel.prototype.update = async (
  /** @type {string} */ id,
  /** @type {Partial<StoredProcedure>} */ patch,
) => {
  procedures.set(id, { ...procedures.get(id), ...patch });
  return 1;
};
Object.assign(AutomationTemplateModel.prototype, { listAll: async () => [] });
Object.assign(TypeSwitchModel.prototype, { getAll: async () => [] });

/** A trigger type that records what it arms and tears down. */
function recordingType() {
  const type = {
    id: TYPE_ID,
    name: "Ticket opened",
    description: "Fires when a service ticket is opened",
    icon: "i-lucide-ticket",
    configSchema: { type: "object" },
    outputSchema: { type: "object" },
    cluster: "replicated",
    armed: new Set(),
    async activate() {
      const handle = Symbol("handle");
      type.armed.add(handle);
      return handle;
    },
    async deactivate(handle) {
      type.armed.delete(handle);
    },
  };
  return type;
}

async function until(condition, what) {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** @param {string} id */
const armErrorOf = (id) => procedures.get(id).armErrors ?? "";

void test("a late trigger type arms its procedures, and a reload re-arms them", async () => {
  await subscriptions.hydrate();
  assert.match(subscriptions.activationErrorOf("P1"), /is not available/);
  assert.match(armErrorOf("P2"), /unknownType/);

  const first = recordingType();
  internal.RegisterTriggerType.register(TYPE_ID, first);
  await until(() => first.armed.size === 2, "both procedures to arm");
  await until(
    () => armErrorOf("P1") === "" && armErrorOf("P2") === "",
    "arm errors to clear",
  );
  assert.equal(subscriptions.activationErrorOf("P1"), undefined);

  internal.RegisterTriggerType.unregister(TYPE_ID);
  const second = recordingType();
  internal.RegisterTriggerType.register(TYPE_ID, second);
  await until(() => first.armed.size === 0, "every old handle to be torn down");
  await until(() => second.armed.size === 2, "the new definition to arm both");

  internal.RegisterTriggerType.unregister(TYPE_ID);
  await until(() => second.armed.size === 0, "teardown");
  await until(() => /unknownType/.test(armErrorOf("P1")), "the arm error");

  await subscriptions._deactivateAll();
});

void test("a trigger whose type is turned off in the library shows no arm error left from before", async (t) => {
  t.after(async () => {
    internal.RegisterTriggerType.unregister(TYPE_ID);
    await subscriptions._deactivateAll();
  });
  const refusing = recordingType();
  refusing.activate = () => Promise.reject(new Error("queue unreachable"));
  internal.RegisterTriggerType.register(TYPE_ID, refusing);
  await subscriptions.hydrate();
  assert.match(armErrorOf("P1"), /queue unreachable/);

  t.mock.method(TypeSwitchModel.prototype, "getAll", async () => [
    { kind: "trigger", typeId: TYPE_ID, enabled: false },
  ]);
  await subscriptions.onProcedureChange();

  assert.equal(armErrorOf("P1"), "");
});

void test("a follower drops the missing type it reported once the type is registered for the leader", async (t) => {
  t.after(async () => {
    subscriptions.useLeadershipSource(() => true);
    internal.RegisterTriggerType.unregister(TYPE_ID);
    await subscriptions._deactivateAll();
  });
  subscriptions.useLeadershipSource(() => false);
  await subscriptions.hydrate();
  assert.match(armErrorOf("P1"), /unknownType/);

  const singleton = recordingType();
  singleton.cluster = "singleton";
  internal.RegisterTriggerType.register(TYPE_ID, singleton);
  await until(() => armErrorOf("P1") === "", "the arm error to clear");
});

void test("a follower leaves a singleton trigger unarmed until it leads, and disarms it when it stops leading", async (t) => {
  t.after(async () => {
    subscriptions.useLeadershipSource(() => true);
    internal.RegisterTriggerType.unregister(TYPE_ID);
    await subscriptions._deactivateAll();
  });
  const singleton = recordingType();
  singleton.cluster = "singleton";
  internal.RegisterTriggerType.register(TYPE_ID, singleton);
  let leader = false;
  subscriptions.useLeadershipSource(() => leader);

  await subscriptions.hydrate();
  assert.equal(singleton.armed.size, 0);

  leader = true;
  await subscriptions.onBecameLeader();
  assert.equal(singleton.armed.size, 2);

  leader = false;
  await subscriptions.onLostLeadership();
  assert.equal(singleton.armed.size, 0);
});

void test("a reconcile that read leadership before a shutdown leaves nothing armed once _deactivateAll() returns", async (t) => {
  t.after(async () => {
    subscriptions.useLeadershipSource(() => true);
    internal.RegisterTriggerType.unregister(TYPE_ID);
    await subscriptions._deactivateAll();
  });
  const singleton = recordingType();
  singleton.cluster = "singleton";
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const activate = singleton.activate.bind(singleton);
  singleton.activate = async () => {
    entered.resolve();
    await resume.promise;
    return activate();
  };
  internal.RegisterTriggerType.register(TYPE_ID, singleton);
  let leader = false;
  subscriptions.useLeadershipSource(() => leader);
  await subscriptions.hydrate();

  leader = true;
  const promotion = subscriptions.onBecameLeader();
  await entered.promise;
  leader = false;
  const teardown = subscriptions._deactivateAll();
  resume.resolve();
  await teardown;

  assert.equal(singleton.armed.size, 0);
  await promotion;
});

void test(
  "a reconcile stuck on the database does not hold _deactivateAll() past its cap, and its handles are torn down at once",
  { timeout: 10_000 },
  async (t) => {
    const stuck = Promise.withResolvers();
    t.after(async () => {
      mock.timers.reset();
      readGate = undefined;
      stuck.resolve();
      internal.RegisterTriggerType.unregister(TYPE_ID);
      await subscriptions._deactivateAll();
    });
    const replicated = recordingType();
    internal.RegisterTriggerType.register(TYPE_ID, replicated);
    await subscriptions.hydrate();
    assert.equal(replicated.armed.size, 2);

    readGate = stuck.promise;
    void subscriptions.onProcedureChange();
    mock.timers.enable({ apis: ["setTimeout"] });
    let returned = false;
    const teardown = subscriptions._deactivateAll().then(() => {
      returned = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(2_000);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(returned, true, "_deactivateAll() returned within its cap");
    assert.equal(replicated.armed.size, 0);
    await teardown;
  },
);

void test("a reload during activation releases each definition's own handles", async (t) => {
  t.after(async () => {
    await subscriptions._deactivateAll();
    internal.RegisterTriggerType.unregister(TYPE_ID);
  });
  const first = recordingType();
  const second = recordingType();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const activate = first.activate.bind(first);
  first.activate = async () => {
    entered.resolve();
    await release.promise;
    return activate();
  };
  internal.RegisterTriggerType.register(TYPE_ID, first);
  const boot = subscriptions.hydrate();
  await entered.promise;
  internal.RegisterTriggerType.unregister(TYPE_ID);
  internal.RegisterTriggerType.register(TYPE_ID, second);
  release.resolve();
  await boot;
  await subscriptions.onProcedureChange();
  assert.equal(first.armed.size, 0);
  assert.equal(second.armed.size, 2);
  await subscriptions._deactivateAll();
  assert.equal(second.armed.size, 0);
});

void test("a trigger with the id __proto__ that fails to arm keeps its arm error under that id", async (t) => {
  t.after(async () => {
    procedures.delete("P3");
    await subscriptions._deactivateAll();
  });
  procedures.set("P3", {
    _id: "P3",
    name: "Three",
    enabled: true,
    graph: JSON.stringify({
      nodes: [
        {
          id: "__proto__",
          kind: "trigger",
          typeId: "support.never-registered",
          config: {},
          position: { x: 0, y: 0 },
        },
      ],
      triggerEdges: [],
      dataEdges: [],
    }),
    revision: 1,
    version: 1,
  });
  await subscriptions.hydrate();
  await until(() => armErrorOf("P3") !== "", "the arm error");
  assert.match(armErrorOf("P3"), /^\{"__proto__":\{[^}]*unknownType/);
});
