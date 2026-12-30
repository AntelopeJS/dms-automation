const assert = require("node:assert/strict");
const { test } = require("node:test");
const { isCallable } = require("../../tests/helpers/module-load.cjs");
const { isRecord } = require("./helpers/setup.cjs");
const {
  vue,
  openBuilder,
  step,
  graphOf,
  procedure,
} = require("./helpers/builder.cjs");
const {
  seedSubgraphPath,
} = require("../app/build/composables/editor/useSubgraphNavigation.ts");

/** @param {string[]} ids */
const templateGraph = (ids) =>
  graphOf([
    step("gi", "groupInput"),
    step("go", "groupOutput"),
    ...ids.map((id) => step(id)),
  ]);

void test("a template instance cannot be entered until forked into a local group", async () => {
  const tplPorts = [{ name: "main", kind: "trigger", direction: "in" }];
  const builder = await openBuilder({
    query: { selected: "A" },
    request: async (url) => {
      if (url.endsWith("/templates/T")) {
        return {
          _id: "T",
          name: "Shared",
          ports: tplPorts,
          subgraph: templateGraph(["inner"]),
          updated_at: "2026-01-01T00:00:00.000Z",
        };
      }
      return procedure(
        "A",
        graphOf([
          step("inst", "group", {
            templateId: "T",
            ports: tplPorts,
          }),
        ]),
      );
    },
  });
  builder.ctx.selectedNodeId.value = "inst";
  assert.equal(builder.nav.canEnterGroup.value, false);
  assert.equal(builder.saveTemplate.canSaveAsTemplate.value, false);
  assert.equal(builder.fork.canForkToLocal.value, true);
  builder.nav.onGroupEnter({ id: "inst" });
  assert.equal(builder.ctx.subgraphPath.value.length, 1);

  await builder.fork.submitFork();
  assert.equal(builder.fork.canForkToLocal.value, false);
  assert.equal(builder.nav.canEnterGroup.value, true);
  assert.equal(builder.saveTemplate.canSaveAsTemplate.value, true);
  builder.nav.onGroupEnter({ id: "inst" });
  assert.equal(builder.ctx.subgraphPath.value.length, 2);
  assert.deepEqual(
    builder.ctx.currentGraph.value?.nodes.map((n) => n.id),
    ["gi", "go", "inner"],
  );
  builder.close();
});

void test("palette templates keep valid summaries in procedure mode and stay omitted in template mode", async () => {
  const validPort = { name: "main", kind: "trigger", direction: "in" };
  /** @type {import("./helpers/builder.cjs").BuilderOptions["useApiData"]} */
  const withTransform =
    (read, request) =>
    (/** @type {unknown} */ source, /** @type {unknown} */ opts) => {
      const res = read(source);
      if (isCallable(opts)) {
        if (vue.toValue(source) === null) return res;
        return Object.assign(
          Promise.resolve(opts({ $authFetch: request })).then(
            (/** @type {unknown} */ val) => {
              res.data.value = val;
            },
          ),
          res,
        );
      }
      if (isRecord(opts) && isCallable(opts.transform)) {
        res.data.value = opts.transform(res.data.value);
      }
      return res;
    };

  const procBuilder = await openBuilder({
    query: { selected: "A" },
    reads: {
      "/templates?fields=name,icon,ports": {
        results: [
          {
            _id: "t1",
            name: "One",
            icon: "i-ph-star",
            ports: [validPort],
            extra: "ignored",
          },
          { _id: "bad-no-name", ports: [] },
          { _id: "bad-port", name: "Bad", ports: [{ name: 42 }] },
        ],
      },
    },
    useApiData: withTransform,
    request: async () => procedure("A", graphOf([step("a")])),
  });
  assert.deepEqual(procBuilder.ctx.palettesTemplates.value, [
    { _id: "t1", name: "One", icon: "i-ph-star", ports: [validPort] },
  ]);
  procBuilder.close();

  const tplBuilder = await openBuilder({
    query: { template: "T" },
    reads: {
      "/templates/T": {
        _id: "T",
        name: "Tpl",
        ports: [],
        subgraph: templateGraph([]),
      },
      "/templates?fields=name,icon,ports": { results: [] },
    },
    useApiData: withTransform,
    request: async () => ({}),
  });
  assert.equal(tplBuilder.ctx.palettesTemplates.value, undefined);
  assert.deepEqual(tplBuilder.ctx.subgraphPath.value, [
    { kind: "template", id: "T", name: "Tpl" },
  ]);
  tplBuilder.close();
});

void test("seedSubgraphPath seeds the root segment for procedure and template modes and clears when unselected", async () => {
  const procBuilder = await openBuilder({
    query: { selected: "A" },
    request: async () => procedure("A", graphOf([step("a")])),
  });
  assert.deepEqual(procBuilder.ctx.subgraphPath.value, [
    { kind: "procedure", id: "A", name: "Procedure A" },
  ]);
  procBuilder.ctx.selected.value = null;
  seedSubgraphPath(procBuilder.ctx);
  assert.deepEqual(procBuilder.ctx.subgraphPath.value, []);
  procBuilder.close();
});
