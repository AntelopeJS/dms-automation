const assert = require("node:assert/strict");
const { test } = require("node:test");
const { API, component, run } = require("./server-render.cjs");
const { mount, wait } = require("./helpers/browser.cjs");

/** @param {string} id */
const runOf = (id) => ({
  ...run,
  _id: id,
  trace: {
    steps: [
      {
        nodeId: "n1",
        name: { nodeId: "n1", label: `Step of ${id}` },
        fireId: "f1",
        startMs: 0,
        durationMs: 8,
        status: "ok",
        depth: 0,
      },
    ],
    skipped: [],
    edgesTaken: [],
  },
});

void test("the next run opens with its steps folded, whatever was open in the one before", async () => {
  globalThis.useAuthFetch = () => ({
    $authFetch: async (/** @type {string} */ url) =>
      runOf(url.split("/").at(-1) ?? ""),
  });
  const page = mount(component("RunTrace.vue"), {
    apiUrl: API,
    runsUrl: "/r",
    builderUrl: "/b",
    traceUrl: "/t",
  });
  /** @param {string} id */
  const show = async (id) => {
    page.runtime.route.fullPath = `/t?run=${id}`;
    page.runtime.route.query = { run: id };
    await wait(40);
  };
  const timeline = () => page.find("DmsAutomationRunWaterfall");
  await show("run-1");
  const first = timeline();
  assert.ok(first);
  await show("run-2");
  assert.match(JSON.stringify(timeline()?.props.steps), /Step of run-2/);
  assert.notEqual(timeline(), first, "the timeline kept its open rows");
  page.unmount();
});
