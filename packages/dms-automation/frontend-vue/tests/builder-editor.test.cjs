const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  vue,
  settle,
  gate,
  openBuilder,
  step,
  graphOf,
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
