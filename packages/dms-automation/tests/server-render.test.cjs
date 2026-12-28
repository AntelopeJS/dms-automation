const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const {
  API,
  component,
  paths,
  respond,
  serverRender,
  vue,
} = require("./server-render.cjs");

/**
 * What the builder hands over under keys of its own: the procedure it opens,
 * named in the URL or the last updated one, and the templates its palette
 * places.
 */
const keyed = {
  "dms-automation-builder-procedure:p-cron":
    /** @param {import("./server-render.cjs").Read} read */
    (read) => read.url === `${API}/procedures/p-cron`,
  "dms-automation-builder-procedure:":
    /** @param {import("./server-render.cjs").Read} read */
    (read) => read.url === `${API}/procedures?limit=1`,
  "dms-automation-palette-templates":
    /** @param {import("./server-render.cjs").Read} read */
    (read) => read.url === `${API}/templates?fields=name,icon,ports`,
};
/**
 * @param {string} url
 * @param {number} [settle]
 */
const builder = (url, settle) =>
  serverRender(
    component("GraphEditor.vue"),
    { apiUrl: API },
    { url, respond, keyed, settle },
  );

void describe("builder", () => {
  void test("reads what it opens, its palette and its bar once, and hands every answer over", async () => {
    const render = await builder("/modules/automation/builder?selected=p-cron");
    assert.deepEqual(paths(render.reads), [
      "GET /action-types",
      "GET /data-node-types",
      "GET /node-kinds",
      "GET /procedures/p-cron",
      "GET /procedures/p-cron/runs",
      "GET /procedures/p-cron/triggers",
      "GET /procedures/summary",
      "GET /templates",
      "GET /trigger-types",
    ]);
    assert.deepEqual(render.untransferred, []);
    assert.doesNotMatch(
      JSON.stringify(render.payload.data["dms-automation-palette-templates"]),
      /subgraph/,
    );
    assert.match(render.html, /every day at 03:00/);
  });

  void test("opens the last updated procedure, and reads no other, when the URL names none", async () => {
    const render = await builder("/modules/automation/builder");
    assert.deepEqual(
      render.reads
        .map((read) => read.url)
        .filter((url) => /\/procedures(\?|\/p-[a-z]+$)/.test(url)),
      [`${API}/procedures?limit=1`],
    );
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /every day at 03:00/);
  });

  void test("leaves the draft check and the test payload to the browser", async () => {
    const render = await builder(
      "/modules/automation/builder?selected=p-cron",
      700,
    );
    assert.deepEqual(
      render.reads.filter(
        (read) => read.method === "POST" || read.url.endsWith("/last-payload"),
      ),
      [],
    );
  });

  void test("opens a template without reading the procedures", async () => {
    const render = await builder("/modules/automation/builder?template=tpl-1");
    assert.deepEqual(paths(render.reads), [
      "GET /action-types",
      "GET /data-node-types",
      "GET /node-kinds",
      "GET /templates",
      "GET /templates/tpl-1",
      "GET /trigger-types",
    ]);
    assert.deepEqual(render.untransferred, []);
  });

  void test("says a template does not exist from the server, and hands the failure over", async () => {
    const render = await builder("/modules/automation/builder?template=gone");
    assert.deepEqual(render.untransferred, []);
    assert.deepEqual(
      Object.values(render.payload.errors).map((error) => error.statusCode),
      [404],
    );
    assert.match(render.html, /dms_automation\.editor\.templateNotFound/);
  });
});

void describe("library", () => {
  void test("renders a catalog and where its entries are used", async () => {
    const render = await serverRender(
      component("LibraryCatalog.vue"),
      { kind: "triggers", apiUrl: API, builderUrl: "/b" },
      { url: "/modules/automation/library?tab=triggers", respond },
    );
    assert.deepEqual(paths(render.reads), [
      "GET /library/usage/triggers",
      "GET /trigger-types",
    ]);
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /Webhook/);
  });

  void test("renders the templates, the one shown filled in its form, and where it is used", async () => {
    const render = await serverRender(
      component("LibraryTemplates.vue"),
      { apiUrl: API, builderUrl: "/b" },
      { url: "/modules/automation/library?tab=templates", respond },
    );
    assert.deepEqual(paths(render.reads), [
      "GET /procedures/summary",
      "GET /templates",
      "GET /templates/tpl-1/usages",
    ]);
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /modelvalue="Notify team"/i);
  });

  void test("reads the webhook address once for every endpoint of the page", async () => {
    const WebhookEndpoint = component("WebhookEndpoint.vue");
    const render = await serverRender(
      {
        render: () => [
          vue.h(WebhookEndpoint, { path: "/a" }),
          vue.h(WebhookEndpoint, { path: "/b", compact: true }),
        ],
      },
      {},
      { respond },
    );
    assert.deepEqual(paths(render.reads), ["GET /library/webhook-base"]);
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /https:\/\/hooks\.example\.test\/b/);
  });
});

void test("the builder and the templates read only the summary fields they show, as one request", async () => {
  const builderRender = await builder(
    "/modules/automation/builder?selected=p-cron",
  );
  const templatesRender = await serverRender(
    component("LibraryTemplates.vue"),
    { apiUrl: API, builderUrl: "/b" },
    { url: "/modules/automation/library?tab=templates", respond },
  );
  for (const { reads } of [builderRender, templatesRender])
    assert.deepEqual(
      reads.map((read) => read.url).filter((url) => url.includes("/summary")),
      [`${API}/procedures/summary?fields=name,description,status`],
    );
});

void describe("webhook endpoint", () => {
  void test("offers the URL the server answers on, for a path typed with spaces and a trailing slash", async () => {
    const { html } = await serverRender(
      component("WebhookEndpoint.vue"),
      { path: " /webhooks/orders/ " },
      { respond },
    );
    assert.match(
      html,
      /&#39;https:\/\/hooks\.example\.test\/webhooks\/orders&#39;/,
    );
    assert.doesNotMatch(html, /orders\/|test \//);
  });
});

void describe("run trace", () => {
  /** @param {string} id */
  const trace = (id) =>
    serverRender(
      component("RunTrace.vue"),
      { apiUrl: API, runsUrl: "/r", builderUrl: "/b", traceUrl: "/t" },
      { url: `/modules/automation/trace?run=${id}`, respond },
    );

  void test("renders the run and hands it over", async () => {
    const render = await trace("run-1");
    assert.deepEqual(paths(render.reads), ["GET /runs/run-1"]);
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /Failing call/);
  });

  void test("says a run does not exist from the server", async () => {
    const render = await trace("gone");
    assert.deepEqual(render.untransferred, []);
    assert.match(render.html, /dms_automation\.trace\.notFound/);
  });
});

void describe("run now dialog", () => {
  void test("reads the last payload only once opened", async () => {
    const render = await serverRender(
      component("Editor/RunNowDialog.vue"),
      {
        apiUrl: API,
        procedureId: "p-echo",
        procedureName: "Manual echo",
        triggers: [{ nodeId: "manual-1", typeId: "manual", text: "Manual" }],
        open: false,
      },
      { respond },
    );
    assert.deepEqual(render.reads, []);
    assert.deepEqual(render.payload.data, {});
  });
});
