const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const {
  API,
  component,
  paths,
  respond,
  run,
  serverRender,
} = require("./server-render.cjs");

void describe("run drawer and log", () => {
  void test("reads the run of the row opened through useApiData, and hands it over", async (t) => {
    t.mock.timers.enable({
      apis: ["Date"],
      now: new Date("2026-10-15T08:00:00.000Z"),
    });
    const render = await serverRender(
      component("RunPeek.vue"),
      {
        rowData: { _id: "run-1" },
        apiUrl: API,
        traceUrl: "/t",
        builderUrl: "/b",
      },
      { respond },
    );
    assert.deepEqual(paths(render.reads), ["GET /runs/run-1"]);
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /Oct 14, 8:00 AM · 1 s · Manual/);
  });

  void test("leaves the run's name to the row header, pins its actions to the bottom", async () => {
    const props = {
      rowData: { _id: "run-1" },
      apiUrl: API,
      traceUrl: "/t",
      builderUrl: "/b",
    };
    const { html } = await serverRender(component("RunPeek.vue"), props, {
      respond,
    });
    assert.doesNotMatch(html, /Failing call/);
    assert.match(html, /^<div class="flex flex-1 flex-col gap-4">/);
    assert.match(html, /<div data-stub="DmsContainerFooter" justify="start">/);
    assert.doesNotMatch(html, /dms-form-foot|min-height/);
    assert.equal(html.match(/class="whitespace-nowrap"/g).length, 2);
  });

  void test("wraps a step's name while its bar takes a line of its own", async () => {
    const label = "Assign the on-call technician of the week";
    const step = {
      nodeId: "n1",
      name: { nodeId: "n1", label },
      fireId: "f1",
      startMs: 0,
      durationMs: 8,
      status: "ok",
      depth: 0,
    };
    const props = { steps: [step], skipped: [], totalMs: 8, pathOnly: true };
    const { html } = await serverRender(
      component("Run/RunWaterfall.vue"),
      props,
      { respond },
    );
    assert.match(
      html,
      new RegExp(
        `class="break-words @xl:truncate text-sm text-highlighted">${label}<`,
      ),
    );
  });

  void test("says a run of the row does not exist", async () => {
    const render = await serverRender(
      component("RunPeek.vue"),
      {
        rowData: { _id: "gone" },
        apiUrl: API,
        traceUrl: "/t",
        builderUrl: "/b",
      },
      { respond },
    );
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /dms_automation\.trace\.loadError/);
  });

  void test("reads the log a run did not come with, and hands it over", async () => {
    const render = await serverRender(
      component("Run/RunLogList.vue"),
      { apiUrl: API, runId: "run-1", names: new Map() },
      { respond },
    );
    assert.deepEqual(paths(render.reads), ["GET /runs/run-1/logs"]);
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /Refused connection/);
  });
});

void describe("run comparison", () => {
  void test("compares a group by the steps it ran, and names a step since removed as such", async () => {
    const REMOVED = "8f14e45f-ceea-467f-a0e6-3a1c0f5b1c11";
    const { html } = await serverRender(
      component("Run/RunCompare.vue"),
      {
        run: {
          ...run,
          durationMs: 10,
          lastSuccess: {
            runId: "run-0",
            startedAt: "2026-10-14T07:00:00.000Z",
            durationMs: 37,
            stepDurations: { "grp-1__a": 10, "grp-1__b": 20, [REMOVED]: 7 },
          },
          graph: {
            nodes: [{ id: "grp-1", kind: "group", label: "Enrich order" }],
          },
          trace: {
            steps: [
              {
                nodeId: "grp-1__a",
                name: { nodeId: "grp-1__a", label: "Read the order" },
                fireId: "f1",
                startMs: 0,
                durationMs: 10,
                status: "failed",
                depth: 1,
              },
            ],
            skipped: [],
          },
        },
        traceUrl: "/t",
      },
      { respond },
    );
    assert.match(html, /Read the order/);
    assert.doesNotMatch(html, /Enrich order/);
    assert.doesNotMatch(html, new RegExp(REMOVED));
    assert.match(html, /dms_automation\.trace\.compareRemoved/);
  });
});
