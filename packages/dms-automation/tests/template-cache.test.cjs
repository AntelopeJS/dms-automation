const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { Logging } = require("@antelopejs/interface-core/logging");
const redis = require("@antelopejs/interface-redis");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const bus = require("../dist/cluster/bus.js");
const { instanceId } = require("../dist/cluster/instance.js");
const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const {
  AutomationTemplateModel,
} = require("../dist/db/models/automation_template.model.js");
const { TypeSwitchModel } = require("../dist/db/models/type_switch.model.js");
const { TemplatesController } = require("../dist/routes/templates.js");
const { subscriptions } = require("../dist/runtime/subscriptions.js");
const { templates } = require("../dist/runtime/templateCacheState.js");

/** The template as the database holds it. */
let name = "v1";
const row = () => ({
  _id: "T",
  name,
  description: "",
  icon: "",
  ports: [],
  subgraph: { nodes: [], triggerEdges: [], dataEdges: [] },
  updated_at: new Date(0),
  created_at: new Date(0),
});

Object.assign(ProcedureModel.prototype, { listEnabled: async () => [] });
Object.assign(TypeSwitchModel.prototype, { getAll: async () => [] });
Object.assign(AutomationTemplateModel.prototype, {
  listAll: async () => [row()],
  getById: async () => row(),
  findUsages: async () => [],
});

/** @param {string} next */
async function editedByPeer(next) {
  name = next;
  await subscriptions.onBusMessage({
    kind: "template-change",
    id: "T",
    origin: "peer",
  });
}

void test("a template edit that could not be read is read again by the next reconcile", async (t) => {
  t.mock.method(Logging, "Error", () => {});
  await subscriptions.hydrate();
  const read = t.mock.method(AutomationTemplateModel.prototype, "getById", () =>
    Promise.reject(new Error("connection reset")),
  );
  await editedByPeer("v2");
  read.mock.restore();

  await subscriptions.onProcedureChange();

  assert.equal(templates.get("T")?.name, "v2");
});

void test("a peer's template edit during the boot wins over the list read before it", async (t) => {
  /** @type {PromiseWithResolvers<void>} */
  const answer = Promise.withResolvers();
  t.mock.method(
    AutomationTemplateModel.prototype,
    "listAll",
    async () => {
      const rows = [row()];
      await answer.promise;
      return rows;
    },
    { times: 1 },
  );

  const boot = subscriptions.hydrate();
  await new Promise((resolve) => setImmediate(resolve));
  await editedByPeer("v3");
  answer.resolve();
  await boot;

  assert.equal(templates.get("T")?.name, "v3");
});

void test("a created template is cached and told to the peers, on one read of the templates before its write and one after", async (t) => {
  /** @type {unknown[]} */
  const published = [];
  const listener = {
    on() {},
    async subscribe() {},
    async unsubscribe() {},
    async quit() {},
  };
  void redis.internal.UnsetClient();
  redis.internal.SetClient({
    duplicate: () => listener,
    /** @param {string} _channel @param {string} message */
    async publish(_channel, message) {
      published.push(JSON.parse(message));
    },
  });
  t.after(() => bus.close());
  await bus.start(
    () => {},
    () => {},
  );
  const model = AutomationTemplateModel.prototype;
  const read = t.mock.method(model, "listAll");
  const created = { ...row(), _id: "created", name: "Created" };
  let readsBeforeWrite = 0;
  t.mock.method(model, "create", async () => {
    readsBeforeWrite = read.mock.callCount();
    return created;
  });
  t.mock.method(model, "getById", async () => created);
  /** @param {string} kind */
  const end = (kind) => ({
    id: kind,
    kind,
    config: {},
    position: { x: 0, y: 0 },
  });

  await new TemplatesController().create(
    { _id: "ann", name: "Ann", email: "ann@example.com" },
    {
      name: "Created",
      ports: [],
      subgraph: {
        nodes: [end("groupInput"), end("groupOutput")],
        triggerEdges: [],
        dataEdges: [],
      },
    },
  );

  assert.equal(templates.get("created")?.name, "Created");
  assert.deepEqual(published, [
    { kind: "template-change", id: "created", origin: instanceId },
  ]);
  assert.deepEqual([readsBeforeWrite, read.mock.callCount()], [1, 2]);
});
