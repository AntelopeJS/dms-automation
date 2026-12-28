const assert = require("node:assert/strict");
const { test } = require("node:test");
const { builtinActions, builtinTriggers } = require("../dist/runtime/builtins");
const {
  REDACTED,
  scrubRunLog,
  secretsOf,
} = require("../dist/runtime/boundRunLog.js");
const { run } = require("../dist/runtime/executor.js");
const { registry } = require("../dist/runtime/registry.js");
const { traceOf } = require("../dist/runtime/trace.js");

for (const t of builtinTriggers) registry.addTrigger(t.id, t);
for (const a of builtinActions) registry.addAction(a.id, a);
registry.addAction("test.fail", {
  id: "test.fail",
  name: "Fail",
  execute: async (
    /** @type {import("@antelopejs/interface-dms-automation").JsonObject} */ inputs,
  ) => {
    throw new Error(`refused ${String(inputs.query?.token)}`);
  },
});

/** @param {string} id @param {string} kind @param {object} [extra] */
const node = (id, kind, extra = {}) => ({
  id,
  kind,
  config: {},
  position: { x: 0, y: 0 },
  ...extra,
});

/** @param {string} from @param {string} to @param {string} [branch] */
const edge = (from, to, branch) => ({
  id: `${from}-${to}`,
  from: branch ? { node: from, branch } : { node: from },
  to: { node: to },
});

/** A webhook, a switch on "refund", a Try/Catch whose step fails on the query. */
const GRAPH = {
  nodes: [
    node("t", "trigger", { typeId: "webhook" }),
    node("choose", "switch", {
      config: { value: "refund", cases: ["refund"] },
    }),
    node("log-query", "action", { typeId: "log.message" }),
    node("guard", "tryCatch"),
    node("refuse", "action", { typeId: "test.fail" }),
  ],
  triggerEdges: [
    edge("t", "choose"),
    edge("choose", "log-query", "refund"),
    edge("log-query", "guard"),
    edge("guard", "refuse", "try"),
  ],
  dataEdges: [
    {
      id: "q1",
      from: { node: "t", port: "query" },
      to: { node: "log-query", field: "value" },
    },
    {
      id: "q2",
      from: { node: "t", port: "query" },
      to: { node: "refuse", field: "query" },
    },
  ],
};

/** @param {string} token */
async function storedAfter(token) {
  const payload = { method: "POST", headers: {}, query: { token }, params: {} };
  const result = await run(GRAPH, "t", payload);
  assert.equal(result.status, "ok", result.errorMessage);
  const log = scrubRunLog(result.logs, secretsOf(payload));
  const { steps, skipped, edgesTaken } = traceOf(GRAPH, log);
  return {
    log,
    trace: {
      steps: steps.map(({ nodeId, status, branch }) => [
        nodeId,
        status,
        branch,
      ]),
      skipped,
      edgesTaken,
    },
  };
}

for (const token of [
  "executing",
  "executed",
  "branch",
  "refund",
  "log-query",
  "action",
  "switch",
]) {
  void test(`a call whose credential reads "${token}" leaves the same trace as any other`, async () => {
    const [ordinary, crafted] = [
      await storedAfter("tok-SECRET-1"),
      await storedAfter(token),
    ];
    assert.equal(ordinary.trace.steps.length, 4);
    assert.deepEqual(crafted.trace, ordinary.trace);
  });
}

void test("a credential in an error message or a logged value is still scrubbed", async () => {
  const { log } = await storedAfter("tok-SECRET-1");
  assert.doesNotMatch(JSON.stringify(log), /SECRET/);
  assert.ok(log.entries.some((e) => e.message === `refused ${REDACTED}`));
  assert.ok(
    log.entries.some(
      (e) =>
        e.nodeId === "log-query" &&
        e.value !== undefined &&
        JSON.stringify(e.value).includes(REDACTED),
    ),
  );
});
