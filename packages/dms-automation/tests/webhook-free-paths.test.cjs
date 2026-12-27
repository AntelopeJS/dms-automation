const assert = require("node:assert/strict");
const { test } = require("node:test");
const { holdProcedures } = require("./helpers/procedure-table.cjs");
const { withFreeWebhookPaths } = require("../dist/runtime/webhookRoutes.js");

/** @param {[method: string, path: string][]} routes */
const webhooks = (routes) => ({
  nodes: routes.map(([method, path], i) => ({
    id: `w${i}`,
    kind: "trigger",
    typeId: "webhook",
    config: { method, path },
    position: { x: 0, y: 0 },
  })),
  triggerEdges: [],
  dataEdges: [],
});

/**
 * The paths a new procedure gets beside one holding `/hooks/orders/:id`.
 * @param {[method: string, path: string][]} routes
 */
async function freePathsOf(routes) {
  const held = webhooks([
    ["POST", "/hooks/orders/:id"],
    ["POST", "/:any"],
    ["POST", "/hooks/taken"],
  ]);
  holdProcedures([
    { _id: "p", name: "Orders", revision: 1, graph: JSON.stringify(held) },
  ]);
  const { nodes } = await withFreeWebhookPaths(webhooks(routes));
  return nodes.map(({ config }) => config?.path);
}

void test("the copy of a webhook ending in a parameter gets a path of its own", async () => {
  assert.deepEqual(await freePathsOf([["POST", "/hooks/orders/:key"]]), [
    "/hooks/orders-2/:key",
  ]);
  assert.deepEqual(await freePathsOf([["POST", "/:id"]]), ["/webhook-2/:id"]);
  assert.deepEqual(await freePathsOf([["POST", "/hooks/taken"]]), [
    "/hooks/taken-2",
  ]);
});

void test("two methods of one path stay on one path", async () => {
  for (const [path, free] of [
    ["/hooks/meta", "/hooks/meta"],
    ["/hooks/taken", "/hooks/taken-2"],
  ]) {
    assert.deepEqual(
      await freePathsOf([
        ["GET", path],
        ["POST", path],
      ]),
      [free, free],
    );
  }
});
