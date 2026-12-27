const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  API,
  component,
  respond,
  run,
  serverRender,
  vue,
} = require("./server-render.cjs");

globalThis.useI18n = () => ({
  t: (/** @type {string} */ key) => key,
  te: () => false,
  locale: vue.ref("fr"),
});

const step = {
  nodeId: "n1",
  name: { nodeId: "n1", label: "Send" },
  fireId: "f1",
  startMs: 0,
  durationMs: 2400,
  status: "ok",
  depth: 0,
};
const ran = {
  ...run,
  durationMs: 2400,
  trace: { steps: [step], skipped: [], edgesTaken: [] },
  lastSuccess: {
    runId: "run-0",
    startedAt: "2026-10-14T07:00:00.000Z",
    durationMs: 1200,
    stepDurations: { n1: 1200 },
  },
};
const entry = {
  ts: 2400,
  seq: 1,
  fireId: "f1",
  level: "info",
  source: "log",
  message: "sent",
};
/** @type {Map<string, Record<string, unknown>>} */
const PAGES = new Map([
  [
    "Run/RunWaterfall.vue",
    { steps: [step], skipped: [], totalMs: 2400, pathOnly: true },
  ],
  ["Run/RunCompare.vue", { run: ran, traceUrl: "/t" }],
  ["Run/RunFailure.vue", { run: ran, traceUrl: "/t" }],
  [
    "Run/RunLogList.vue",
    {
      apiUrl: API,
      runId: "run-1",
      names: new Map(),
      log: { fires: [], entries: [entry] },
    },
  ],
]);

void test("the server writes a run's durations in the page's language", async () => {
  for (const [file, props] of PAGES) {
    const { html } = await serverRender(component(file), props, { respond });
    assert.match(html, /\b2,4 s\b/, file);
    assert.doesNotMatch(html, />\+?\d\.\d s</, file);
  }
});
