const assert = require("node:assert/strict");
const { DeclareProcedure } = require("@antelopejs/interface-dms-automation");
const { ProceduresController } = require("../../dist/routes/procedures");

const user = { _id: "webhook-order", email: "ann@example.com", name: "Ann" };
const controller = new ProceduresController();

/**
 * Creates a procedure that answers on a webhook path, and enables it.
 *
 * @param {string} id The procedure's id
 * @param {string} path The path
 */
async function enableWebhook(id, path) {
  await DeclareProcedure({
    id,
    name: id,
    enabled: false,
    graph: {
      nodes: [
        {
          id: "t",
          kind: "trigger",
          typeId: "webhook",
          config: { path, method: "POST" },
          position: { x: 0, y: 0 },
        },
        {
          id: "a",
          kind: "action",
          typeId: "log.message",
          config: { message: "hello" },
          position: { x: 200, y: 0 },
        },
      ],
      triggerEdges: [{ id: "e", from: { node: "t" }, to: { node: "a" } }],
      dataEdges: [],
    },
  });
  await controller.setEnabled(user, id, { enabled: true });
}

it("gives a freed webhook path to the oldest of the procedures it overlaps, whatever the ids", async () => {
  const [owner, older, newer] = [
    "webhook-order.m",
    "webhook-order.z",
    "webhook-order.a",
  ];
  await enableWebhook(owner, "/webhooks/order/:id");
  await enableWebhook(older, "/webhooks/order/42");
  await enableWebhook(newer, "/webhooks/order/:any");
  const failing = async () =>
    (await controller.summary(user))
      .filter((row) => row.status === "failing")
      .map((row) => row.procedureId)
      .sort();
  assert.deepEqual(await failing(), [newer, older]);

  await controller.setEnabled(user, owner, { enabled: false });

  assert.deepEqual(await failing(), [newer]);
});
