const assert = require("node:assert/strict");
const { test } = require("node:test");
const { builtinActions, builtinTriggers } = require("../dist/runtime/builtins");
const {
  webhookPathProblem,
} = require("../dist/runtime/builtins/triggers/webhook.js");
const { graphIssues } = require("../dist/runtime/graphIssues.js");
const { registry } = require("../dist/runtime/registry.js");

for (const t of builtinTriggers) registry.addTrigger(t.id, t);
for (const a of builtinActions) registry.addAction(a.id, a);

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

void test("a path whose parameters the router cannot read is refused", () => {
  for (const path of ["/hooks/:a:b", "/hooks/~:id", "/hooks/:id~"]) {
    assert.equal(
      webhookPathProblem(path)?.code,
      "webhookPathParameterInvalid",
      path,
    );
  }
  for (const path of [
    "/hooks/order-:id",
    "/hooks/:id.json",
    "/hooks/:from-:to",
    "/~hooks/:id",
    "/hooks/::rest",
  ]) {
    assert.equal(webhookPathProblem(path), undefined, path);
  }
});

void test("a parameter name cut at a hyphen or an underscore is a warning naming what it matches", () => {
  const warned = graphIssues(webhooks([["POST", "/hooks/:order_id/x"]]));
  assert.deepEqual(
    warned.map(({ severity, code, params, nodeId }) => ({
      severity,
      code,
      params,
      nodeId,
    })),
    [
      {
        severity: "warning",
        code: "webhookParameterCut",
        params: { segment: ":order_id", name: "order", rest: "_id" },
        nodeId: "w0",
      },
    ],
  );
  const read = ["/hooks/order-:id", "/hooks/:from-:to", "/hooks/:id.json"];
  assert.deepEqual(graphIssues(webhooks(read.map((p) => ["POST", p]))), []);
});
