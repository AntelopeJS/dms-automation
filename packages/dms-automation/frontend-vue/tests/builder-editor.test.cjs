const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  vue,
  settle,
  gate,
  openBuilder,
  step,
  graphOf,
  procedure,
} = require("./helpers/builder.cjs");
const {
  createDmsFrontendRuntime,
  provideDmsFrontendRuntime,
} = require("@antelopejs/dms-frontend/templates/vue/frontend-runtime/state.ts");
const {
  useDmsFetch,
} = require("@antelopejs/dms-frontend/templates/vue/frontend-runtime/fetch.ts");
const {
  refreshDmsPageData,
} = require("@antelopejs/dms-frontend/templates/vue/frontend-runtime/data-access.ts");

/** @param {string[]} ids */
const templateGraph = (ids) =>
  graphOf([
    step("gi", "groupInput"),
    step("go", "groupOutput"),
    ...ids.map((id) => step(id)),
  ]);

/** The template T behind the DMS's own data cache, as the browser reads it. */
function storedTemplate() {
  const runtime = createDmsFrontendRuntime();
  /** @type {Record<string, unknown>} */
  let stored = {
    _id: "T",
    name: "Tpl",
    description: "",
    icon: "",
    ports: [],
    subgraph: templateGraph(["old"]),
  };
  /** @type {ReturnType<typeof gate> | null} */
  let held = null;
  /** @type {import("vue").App | null} */
  let mounted = null;
  const options = {
    query: { template: "T" },
    install: (/** @type {import("vue").App} */ app) => {
      mounted = app;
      provideDmsFrontendRuntime(app, runtime);
    },
    /** @type {import("./helpers/builder.cjs").Server} */
    request: async (url, init) => {
      if (init?.method === "PUT") {
        stored = { ...stored, ...structuredClone(init.body) };
        return stored;
      }
      const answer = structuredClone(stored);
      if (held) await held.promise;
      return answer;
    },
    /** @type {import("./helpers/builder.cjs").BuilderOptions["useApiData"]} */
    useApiData:
      (read, request) =>
      (/** @type {string | (() => string | null)} */ source, more = {}) =>
        String(vue.toValue(source)).endsWith("/templates/T")
          ? useDmsFetch(source, { ...more, $fetch: request })
          : read(source),
  };
  return {
    options,
    hold: () => (held = gate()),
    refreshPage: () => mounted?.runWithContext(refreshDmsPageData),
  };
}

/** @param {Awaited<ReturnType<typeof openBuilder>>} builder */
const stepIds = (builder) =>
  builder.ctx.selected.value?.graph.nodes.map((n) => n.id);

void test("a template opened again shows what was saved, not a draft to discard", async () => {
  const template = storedTemplate();
  const first = await openBuilder(template.options);
  first.nav.onGraphUpdate(templateGraph(["old", "added"]));
  assert.equal(await first.save.onSave(), true);
  first.close();
  const reread = template.hold();
  const opening = openBuilder(template.options);
  await settle();
  reread.open();
  const second = await opening;
  await settle(12);
  assert.deepEqual(stepIds(second), ["gi", "go", "old", "added"]);
  assert.equal(second.history.isDirty.value, false);
  second.close();
});

void test("a page refresh keeps the template being edited", async () => {
  const template = storedTemplate();
  const builder = await openBuilder(template.options);
  builder.nav.onGraphUpdate(templateGraph(["old", "edited"]));
  await template.refreshPage();
  await settle(12);
  assert.deepEqual(stepIds(builder), ["gi", "go", "old", "edited"]);
  builder.close();
});

void test("a save that answers after another procedure opened leaves that one as it is", async () => {
  const answer = gate();
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async (url, init) => {
      if (init?.method === "PUT") {
        await answer.promise;
        return {
          version: 2,
          revision: 2,
          issues: [{ severity: "error", message: "problem of A" }],
        };
      }
      if (url.endsWith("/validate")) return { issues: [] };
      return url.endsWith("/B")
        ? procedure("B", graphOf([step("b1"), step("b2")]))
        : procedure("A", graphOf([step("a1")]));
    },
  });
  builder.problems.procedureName.value = "A edited";
  const saving = builder.save.onSave();
  await settle();
  const opening = builder.guards.openProcedure("B");
  await settle();
  builder.guards.answerChoice("discard");
  await opening;
  answer.open();
  await saving;
  await settle();
  assert.equal(builder.history.isDirty.value, false);
  assert.deepEqual(builder.ctx.issues.value, []);
  builder.problems.onCancel();
  assert.deepEqual(stepIds(builder), ["b1", "b2"]);
  builder.close();
});

void test("undoing a change of a template's ports brings the ports back with the graph", async () => {
  const ports = [
    { name: "main", kind: "trigger", direction: "in" },
    { name: "msg", kind: "data", direction: "in" },
  ];
  const builder = await openBuilder({
    query: { template: "T" },
    reads: {
      "/templates/T": {
        _id: "T",
        name: "Tpl",
        ports,
        subgraph: graphOf(
          [step("gi", "groupInput"), step("go", "groupOutput"), step("s")],
          [
            {
              id: "t",
              from: { node: "gi", branch: "main" },
              to: { node: "s" },
            },
          ],
          [
            {
              id: "d",
              from: { node: "gi", port: "msg" },
              to: { node: "s", field: "message" },
            },
          ],
        ),
      },
    },
    request: async () => ({}),
  });
  const portNames = () => builder.ctx.templatePorts.value.map((p) => p.name);
  const wireReads = () =>
    builder.ctx.selected.value?.graph.dataEdges.map((e) => e.from.port);
  builder.groups.onTemplatePortsUpdate([
    ports[0],
    { ...ports[1], name: "text" },
  ]);
  builder.history.onUndo();
  assert.deepEqual([portNames(), wireReads()], [["main", "msg"], ["msg"]]);
  builder.groups.onTemplatePortsUpdate([
    ...builder.ctx.templatePorts.value,
    { name: "x", kind: "data", direction: "in" },
  ]);
  assert.deepEqual(wireReads(), ["msg"]);
  builder.history.onRedo();
  builder.history.onUndo();
  builder.history.onRedo();
  assert.deepEqual([portNames(), wireReads()], [["main", "msg", "x"], ["msg"]]);
  builder.close();
});

/** A Switch on `cases` and a Parallel on `ports`, as the server declares them. */
const branchingKinds = [
  ["switch", "cases"],
  ["parallel", "ports"],
].map(([kind, setting]) => ({
  kind,
  meta: {
    continuationPorts: [],
    sidePorts: [],
    ui: { dynamicTriggerOutsFromConfig: setting },
  },
}));

void test("renaming a Switch case or a Parallel branch keeps its link", async () => {
  const link = (/** @type {string} */ from, /** @type {string} */ branch) => ({
    id: `${from}-${branch}`,
    from: { node: from, branch },
    to: { node: "after" },
  });
  const builder = await openBuilder({
    query: { selected: "A" },
    reads: { "/node-kinds": branchingKinds },
    request: async () =>
      procedure(
        "A",
        graphOf(
          [
            step("sw", "switch", { config: { cases: ["paid", "late"] } }),
            step("par", "parallel", { config: { ports: ["a", "b"] } }),
            step("after"),
          ],
          [link("sw", "paid"), link("sw", "late"), link("par", "b")],
        ),
      ),
  });
  /** @param {string} id @param {Record<string, unknown>} config */
  const configure = (id, config) => {
    const node = builder.ctx.selected.value?.graph.nodes.find(
      (n) => n.id === id,
    );
    assert.ok(node);
    builder.nav.onUpdateNode({ ...node, config });
  };
  configure("sw", { cases: ["paids", "late"] });
  configure("par", { ports: ["a", "c"] });
  configure("sw", { cases: ["late", "late"] });
  assert.deepEqual(
    builder.ctx.selected.value?.graph.triggerEdges.map(
      (e) => `${e.from.node}.${e.from.branch}`,
    ),
    ["sw.paids", "sw.late", "par.c"],
  );
  builder.close();
});

void test("a template save the server refuses says why", async () => {
  const builder = await openBuilder({
    query: { template: "T" },
    reads: {
      "/templates/T": {
        _id: "T",
        name: "Tpl",
        ports: [],
        subgraph: templateGraph([]),
      },
    },
    request: async (_url, init) => {
      if (init?.method !== "PUT") return {};
      throw Object.assign(new Error("400"), {
        status: 400,
        data: {
          error: "invalid graph",
          issues: ['group "g": must declare at least one trigger-input port'],
        },
      });
    },
  });
  builder.problems.procedureName.value = "Renamed";
  assert.equal(await builder.save.onSave(), false);
  await settle();
  const shown = JSON.stringify([builder.toasts, builder.presented]);
  assert.match(shown, /must declare at least one trigger-input port/);
  builder.close();
});

void test("a second save while the first is under way waits for it, and an edit meanwhile stays unsaved", async () => {
  const answer = gate();
  let revision = 1;
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async (url, init) => {
      if (init?.method === "PUT") {
        const fresh = init.body?.expectedRevision === revision;
        if (fresh) revision++;
        await answer.promise;
        if (!fresh)
          throw Object.assign(new Error("409"), {
            status: 409,
            data: { revision },
          });
        return { version: 1, revision, issues: [] };
      }
      if (url.endsWith("/validate")) return { issues: [] };
      return procedure("A", graphOf([step("a")]));
    },
  });
  builder.problems.procedureName.value = "Renamed";
  const first = builder.save.onSave();
  await settle();
  builder.problems.procedureName.value = "Renamed again";
  const second = builder.save.onSave();
  answer.open();
  await settle();
  assert.deepEqual(
    [
      builder.calls.filter((c) => c.method === "PUT").length,
      builder.guards.choiceDialog.value.open,
    ],
    [1, false],
  );
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(builder.history.isDirty.value, true);
  builder.close();
});

void test("a run of a procedure left meanwhile does not show over the one opened since", async () => {
  const started = gate();
  /** @param {string} id */
  const runOf = (id) => ({
    _id: `run-${id}`,
    procedureId: id,
    kind: "test",
    status: "ok",
    startedAt: "2026-01-01",
    durationMs: 5,
    trace: {
      steps: [{ nodeId: `${id}1`, status: "ok", durationMs: 5 }],
      skipped: [],
    },
  });
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async (url) => {
      if (url.endsWith("/test-effects")) return { realEffects: [] };
      if (url.endsWith("/test")) {
        await started.promise;
        return { runId: "run-A" };
      }
      if (url.includes("/runs/")) return runOf("A");
      return url.endsWith("/B")
        ? procedure("B", graphOf([step("B1")]))
        : procedure("A", graphOf([step("A1")]));
    },
  });
  const testing = builder.runs.onTestRun();
  await settle();
  await builder.guards.openProcedure("B");
  started.open();
  await testing;
  await builder.runs.onRunStarted("run-A");
  await settle();
  assert.equal(builder.ctx.selected.value?._id, "B");
  assert.equal(builder.ctx.overlayRun.value, null);
  builder.close();
});

void test("the problems shown are those of the last check of the draft", async () => {
  const older = gate();
  let checks = 0;
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async (url) => {
      if (!url.endsWith("/validate"))
        return procedure("A", graphOf([step("a")]));
      if (checks++ > 0) return { issues: [] };
      await older.promise;
      return { issues: [{ severity: "error", message: "old problem" }] };
    },
  });
  const first = builder.problems.validateDraft();
  await settle();
  await builder.problems.validateDraft();
  older.open();
  await first;
  assert.deepEqual(builder.ctx.issues.value, []);
  builder.close();
});

void test("saving a group as a template under a name another template has says so at the name", async () => {
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async (url, init) => {
      if (url.endsWith("/templates") && init?.method === "POST")
        throw Object.assign(new Error("409"), {
          status: 409,
          data: {
            error: 'a template named "Tpl" already exists',
            code: "name-taken",
          },
        });
      return procedure(
        "A",
        graphOf([
          step("g", "group", {
            label: "Tpl",
            ports: [{ kind: "trigger", direction: "in", name: "main" }],
            subgraph: templateGraph([]),
          }),
        ]),
      );
    },
  });
  builder.ctx.selectedNodeId.value = "g";
  builder.saveTemplate.openSaveAsTemplate();
  await builder.saveTemplate.submitSaveAsTemplate();
  assert.deepEqual(
    [builder.fieldErrors, builder.presented],
    [[{ field: "name", message: "dms_automation.templates.nameTaken" }], []],
  );
  builder.close();
});

void test("an export the server fails says so", async () => {
  const failure = new Error("500");
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async (url) => {
      if (url.endsWith("/export")) throw failure;
      return procedure("A", graphOf([step("a")]));
    },
  });
  await builder.actions.onExport();
  assert.deepEqual(builder.presented, [
    { error: failure, fallbackKey: "dms_automation.editor.exportError" },
  ]);
  builder.close();
});

void test("a step that ran several times shows all its time, and failed if one run failed", async () => {
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async () => procedure("A", graphOf([step("s")])),
  });
  builder.ctx.overlayRun.value = {
    _id: "R",
    procedureId: "A",
    kind: "run",
    status: "failed",
    startedAt: "2026-01-01",
    trace: {
      steps: [
        { nodeId: "s", status: "ok", durationMs: 10 },
        { nodeId: "s", status: "failed", durationMs: 20 },
        { nodeId: "s", status: "ok", durationMs: 30 },
      ],
      skipped: [],
    },
  };
  assert.deepEqual(builder.runs.runStates.value?.get("s"), {
    status: "failed",
    durationMs: 60,
  });
  builder.close();
});

void test("leaving the builder while the run it opens on loads leaves the next page's address alone", async () => {
  const run = gate();
  const builder = await openBuilder({
    query: { selected: "A", run: "R" },
    request: async (url) => {
      if (!url.includes("/runs/")) return procedure("A", graphOf([step("a")]));
      await run.promise;
      return {
        _id: "R",
        procedureId: "A",
        kind: "run",
        status: "ok",
        trace: { steps: [], skipped: [] },
      };
    },
  });
  await settle();
  builder.close();
  builder.route.path = "/modules/automation/runs";
  builder.route.query = { status: "failed" };
  run.open();
  await settle();
  assert.deepEqual(builder.visits, []);
});
