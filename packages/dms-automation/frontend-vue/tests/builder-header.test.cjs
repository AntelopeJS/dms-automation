const assert = require("node:assert/strict");
const { test } = require("node:test");
const { isCallable } = require("../../tests/helpers/module-load.cjs");
const {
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
  useDmsAsyncData,
} = require("@antelopejs/dms-frontend/templates/vue/frontend-runtime/async-data.ts");

const SUMMARY =
  "/api/automation/procedures/summary?fields=name,description,status";

/**
 * The options of a builder open on A, a paused procedure, next to B, a draft,
 * whose reads go through the DMS's own data cache. `waiting` maps the end of
 * a URL to what its answer waits for.
 */
function pausedAndDraft() {
  const runtime = createDmsFrontendRuntime();
  /** @type {Record<string, Promise<unknown>>} */
  const waiting = {};
  /** @type {Record<string, unknown>} */
  const answers = {
    "/procedures/A": procedure("A", graphOf([step("a")])),
    "/procedures/B": procedure("B", graphOf([step("b")])),
    "/get?id=A": { procedureId: "A", status: "paused" },
    "/get?id=B": { procedureId: "B", status: "draft" },
    "/triggers": { triggers: [{ nodeId: "t", typeId: "webhook", text: "w" }] },
    [SUMMARY]: [
      { procedureId: "A", name: "A", description: "", status: "paused" },
      { procedureId: "B", name: "B", description: "", status: "draft" },
    ],
  };
  return {
    waiting,
    options: {
      query: { selected: "A" },
      install: (/** @type {import("vue").App} */ app) =>
        provideDmsFrontendRuntime(app, runtime),
      /** @type {import("./helpers/builder.cjs").Server} */
      request: async (url) => {
        const end = Object.keys(answers).find((key) => url.endsWith(key));
        if (!end) return {};
        await waiting[end];
        return answers[end];
      },
      /** @type {import("./helpers/builder.cjs").BuilderOptions["useApiData"]} */
      useApiData:
        (_read, request) =>
        (
          /** @type {string | (() => string | null)} */ source,
          /** @type {object | undefined} */ handler,
          /** @type {object | undefined} */ more,
        ) =>
          isCallable(handler)
            ? useDmsAsyncData(
                source,
                async () => await handler({ $authFetch: request }),
                more,
              )
            : useDmsFetch(source, { ...handler, $fetch: request }),
    },
  };
}

void test("a procedure whose state is still being read shows none, not the state of the one open before", async () => {
  const { options, waiting } = pausedAndDraft();
  const row = gate();
  waiting["/get?id=B"] = row.promise;
  const builder = await openBuilder(options);
  await settle();
  const shown = () => [
    builder.problems.currentSummary.value?.status,
    builder.triggers.pausedBanner.value?.title.split(" ")[0],
  ];
  assert.deepEqual(shown(), ["paused", "dms_automation.editor.paused.title"]);
  await builder.guards.openProcedure("B");
  await settle();
  assert.equal(builder.ctx.selected.value?._id, "B");
  assert.deepEqual(shown(), [undefined, undefined]);
  row.open();
  await settle();
  assert.deepEqual(shown(), [
    "draft",
    "dms_automation.editor.paused.draftTitle",
  ]);
  builder.close();
});

void test("the switcher reads the procedures each time it opens, and nothing else does", async () => {
  const { options, waiting } = pausedAndDraft();
  const list = gate();
  waiting[SUMMARY] = list.promise;
  const builder = await openBuilder(options);
  await settle();
  await builder.save.onSave();
  await settle();
  const reads = () => builder.calls.filter((c) => c.url === SUMMARY).length;
  assert.equal(reads(), 0);
  const { summaries, summariesPending } = builder.problems;
  builder.ctx.switcherOpen.value = true;
  await settle();
  assert.deepEqual(
    [reads(), summariesPending.value, summaries.value],
    [1, true, []],
  );
  list.open();
  await settle();
  assert.deepEqual(
    [summariesPending.value, summaries.value.map((p) => p.procedureId)],
    [false, ["A", "B"]],
  );
  builder.ctx.switcherOpen.value = false;
  await settle();
  builder.ctx.switcherOpen.value = true;
  await settle();
  assert.equal(reads(), 2);
  builder.close();
});
