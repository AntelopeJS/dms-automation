const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  settle,
  openBuilder,
  step,
  graphOf,
  procedure,
  mountComponent,
} = require("./helpers/builder.cjs");
const NodeInspectorRun =
  require("../app/build/components/editor/NodeInspectorRun.vue").default;

void test("leaving a run that cannot be read, over a procedure that is gone, leaves an address the builder can open", async () => {
  const builder = await openBuilder({
    query: { selected: "gone", run: "R" },
    request: async (url) => {
      const status = url.includes("/runs/") ? 500 : 404;
      throw Object.assign(new Error(String(status)), { status });
    },
  });
  await settle();
  assert.deepEqual(builder.visits, [
    "/modules/automation/builder?selected=gone",
  ]);
  builder.close();
});

void test("a deleted procedure leaves no selected steps to the next one opened", async () => {
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async (url) =>
      url.endsWith("/B")
        ? procedure("B", graphOf([step("b1")]))
        : procedure("A", graphOf([step("a1"), step("a2")])),
  });
  builder.ctx.onSelectionChange({ ids: ["a1", "a2"] });
  assert.equal(builder.groups.canGroupSelection.value, true);
  builder.ctx.selected.value = null;
  await settle();
  await builder.guards.openProcedure("B");
  await settle();
  assert.equal(builder.ctx.selected.value?._id, "B");
  assert.equal(builder.groups.canGroupSelection.value, false);
  builder.close();
});

void test("a step with several problems shows its first error, before any warning", async () => {
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async () => procedure("A", graphOf([step("s")])),
  });
  builder.ctx.issues.value = [
    { nodeId: "s", severity: "warning", message: "a warning" },
    { nodeId: "s", severity: "error", message: "first error" },
    { nodeId: "s", severity: "error", message: "second error" },
  ];
  assert.equal(
    builder.problems.issuesByNode.value.get("s")?.message,
    "first error",
  );
  builder.close();
});

void test("the breadcrumb follows the name of the template being edited", async () => {
  const builder = await openBuilder({
    query: { template: "T" },
    reads: {
      "/templates/T": { _id: "T", name: "Tpl", subgraph: graphOf([]) },
    },
    request: async () => ({}),
  });
  builder.problems.procedureName.value = "Renamed";
  await settle();
  assert.deepEqual(
    builder.nav.breadcrumbItems.value.map((item) => item.label),
    ["Renamed"],
  );
  builder.close();
});

void test("a step cut from the log or still running is not shown as a success on the canvas", async () => {
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async () =>
      procedure("A", graphOf([step("cut"), step("open"), step("loop")])),
  });
  builder.ctx.overlayRun.value = {
    _id: "R",
    procedureId: "A",
    kind: "run",
    status: "ok",
    startedAt: "2026-01-01",
    trace: {
      steps: [
        { nodeId: "cut", status: "truncated", durationMs: null },
        { nodeId: "open", status: "running", durationMs: null },
        { nodeId: "loop", status: "truncated", durationMs: null },
        { nodeId: "loop", status: "ok", durationMs: 30 },
      ],
      skipped: [],
    },
  };
  assert.deepEqual(Object.fromEntries(builder.runs.runStates.value ?? []), {
    cut: { status: "truncated", durationMs: null },
    open: { status: "running", durationMs: null },
    loop: { status: "truncated", durationMs: 30 },
  });
  builder.close();
});

void test("the inspector tells a step cut from the log and one still running from a success", () => {
  Object.assign(globalThis, {
    useI18n: () => ({ t: String, te: () => false }),
    useRegionalFormat: () => ({ dateTimeFormat: () => ({ format: String }) }),
  });
  const pills = ["ok", "failed", "running", "truncated"].map((status) => {
    const view = mountComponent(NodeInspectorRun, {
      runStep: { nodeId: "s", status, durationMs: null, startMs: 0 },
    });
    const { tone, label } = view.all("DmsStatusPill")[0]?.props ?? {};
    view.close();
    return [tone, label];
  });
  assert.deepEqual(pills, [
    ["success", "dms_automation.trace.stepStatus.ok"],
    ["error", "dms_automation.trace.stepStatus.failed"],
    ["info", "dms_automation.trace.stepStatus.running"],
    ["neutral", "dms_automation.trace.stepStatus.truncated"],
  ]);
});
