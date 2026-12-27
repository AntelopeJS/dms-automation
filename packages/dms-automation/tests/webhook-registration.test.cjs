const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { test } = require("node:test");
const {
  getRegisteredRouteHandlers,
  HTTPResult,
  RegisterRoute,
  routesProxy,
} = require("@antelopejs/interface-api");
const {
  webhookRouteConflict,
  webhookTrigger,
} = require("../dist/runtime/builtins/triggers/webhook.js");

const handlerAt = (location) =>
  getRegisteredRouteHandlers().find(
    (entry) => entry.handler.location === location,
  )?.handler;

void test("an armed webhook registers its route under a controller class", async () => {
  const handle = await webhookTrigger.activate(
    { path: "/webhooks/registration-probe", method: "POST" },
    () => undefined,
  );
  try {
    const handler = handlerAt("/webhooks/registration-probe");
    assert.ok(handler?.controller);
    assert.equal(handler.method, "POST");
  } finally {
    await webhookTrigger.deactivate(handle);
  }
});

void test("a deactivated webhook leaves no route behind", async () => {
  const handle = await webhookTrigger.activate(
    { path: "/webhooks/deactivation-probe", method: "GET" },
    () => undefined,
  );
  await webhookTrigger.deactivate(handle);
  assert.equal(handlerAt("/webhooks/deactivation-probe"), undefined);
});

const SECRET = "a-made-up-secret";

/**
 * Arms a webhook, calls it once with each set of headers, and disarms it.
 *
 * @param {{ secret?: string }} settings
 * @param {Record<string, string>[]} calls
 * @returns {Promise<{ statuses: number[], started: import("@antelopejs/interface-dms-automation").JsonObject[] }>}
 *   How each call was answered, and the payloads that started a run
 */
async function callsTo(settings, calls) {
  /** @type {import("@antelopejs/interface-dms-automation").JsonObject[]} */
  const started = [];
  const location = "/webhooks/secret-probe";
  const handle = await webhookTrigger.activate(
    { path: location, method: "POST", ...settings },
    (payload) => {
      started.push(payload);
    },
  );
  /** @type {number[]} */
  const statuses = [];
  try {
    for (const headers of calls) {
      const rawRequest = Object.assign(Readable.from([Buffer.from("{}")]), {
        method: "POST",
        headers,
      });
      /** @type {unknown} */
      const answer = await handlerAt(location).callback({
        rawRequest,
        url: new URL(location, "http://localhost"),
        routeParameters: {},
      });
      assert.ok(answer instanceof HTTPResult);
      statuses.push(answer.getStatus());
    }
  } finally {
    await webhookTrigger.deactivate(handle);
  }
  return { statuses, started };
}

void test("a webhook without a secret, or with an emptied one, starts a run on every call and hands on every header", async () => {
  const headers = { "x-webhook-secret": "anything", "x-note": "kept" };
  for (const settings of [{}, { secret: "" }]) {
    const { statuses, started } = await callsTo(settings, [{}, headers]);
    assert.deepEqual(statuses, [200, 200]);
    assert.deepEqual(started[1].headers, headers);
  }
});

void test("a webhook with a secret answers 401 and starts nothing unless the call carries it, and keeps it out of the payload", async () => {
  const { statuses, started } = await callsTo({ secret: SECRET }, [
    {},
    { "x-webhook-secret": "" },
    { "x-webhook-secret": SECRET.slice(0, -1) },
    { "x-webhook-secret": SECRET.toUpperCase() },
    { "x-webhook-secret": `${SECRET}, ${SECRET}` },
    { "x-webhook-secret": SECRET, "x-note": "kept" },
  ]);
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 200]);
  assert.deepEqual(
    started.map(({ headers }) => headers),
    [{ "x-note": "kept" }],
  );
});

void test("a webhook does not arm with a secret a header cannot carry or that is too short", async () => {
  for (const secret of ["short", " ".repeat(20), "é".repeat(20), 1e20]) {
    await assert.rejects(
      callsTo({ secret }, []),
      /webhook secret must have at least 16 characters/,
      String(secret),
    );
  }
});

void test("a form body keeps every value of a repeated field, whatever the case of its type", async () => {
  /** @type {unknown[]} */
  const bodies = [];
  const location = "/webhooks/form-probe";
  const handle = await webhookTrigger.activate(
    { path: location, method: "POST" },
    ({ body }) => {
      bodies.push(body);
    },
  );
  try {
    for (const type of [
      "application/x-www-form-urlencoded",
      "Application/X-WWW-Form-Urlencoded; charset=UTF-8",
    ]) {
      await handlerAt(location).callback({
        rawRequest: Object.assign(
          Readable.from([Buffer.from("tag=a&tag=b&note=x")]),
          { method: "POST", headers: { "content-type": type } },
        ),
        url: new URL(location, "http://localhost"),
        routeParameters: {},
      });
    }
  } finally {
    await webhookTrigger.deactivate(handle);
  }
  const form = { tag: ["a", "b"], note: "x" };
  assert.deepEqual(bodies, [form, form]);
});

void test("a webhook never shadows a route that answers any method, or a whole subtree", () => {
  const routes = [
    ["any", "/shadow/any"],
    ["get", "/shadow/files/::path"],
  ].map(([method = "", location = ""]) =>
    RegisterRoute({
      mode: "handler",
      method,
      location,
      parameters: [],
      properties: {},
      controller: class {},
      callback: () => undefined,
    }),
  );
  try {
    for (const path of [
      "/shadow/any",
      "/shadow/files/a",
      "/shadow/files/a/b",
    ]) {
      assert.equal(
        webhookRouteConflict("GET", path)?.code,
        "webhookRouteTaken",
        path,
      );
    }
    assert.equal(webhookRouteConflict("GET", "/shadow/other/a"), undefined);
  } finally {
    for (const id of routes) routesProxy.unregister(String(id));
  }
});
