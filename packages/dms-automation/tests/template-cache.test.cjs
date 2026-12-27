const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { Logging } = require("@antelopejs/interface-core/logging");

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);

const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const {
  AutomationTemplateModel,
} = require("../dist/db/models/automation_template.model.js");
const { TypeSwitchModel } = require("../dist/db/models/type_switch.model.js");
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
