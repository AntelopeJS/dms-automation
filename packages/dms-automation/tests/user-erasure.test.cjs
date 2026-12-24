const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { Hook, ExecuteHooks } = require("@antelopejs/interface-dms");
const { holdRuns, readableRuns } = require("./helpers/event-store.cjs");

Schema.list = () =>
  new Map([
    [
      "dms_automation",
      {
        instance: () => ({
          table: () => ({
            filter: () => ({ update: () => ({ run: async () => 0 }) }),
          }),
        }),
      },
    ],
  ]);

const { startUserErasure } = require("../dist/runtime/userErasure.js");

/**
 * @param {string} _id
 * @param {{
 *   triggerPayload?: string;
 *   errorMessage?: string;
 *   log?: { message: string; value?: import("../dist/types/dataValue.js").DataValue };
 * }} fields
 * @returns {import("./helpers/event-store.cjs").StoredRun}
 */
const run = (_id, { triggerPayload = "{}", errorMessage, log }) => ({
  _id,
  startedAt: new Date("2026-12-01T00:00:00Z"),
  triggerPayload,
  errorMessage,
  logs: log && {
    fires: [],
    entries: [
      { fireId: "f0", ts: 0, seq: 1, level: "info", source: "log", ...log },
    ],
  },
});

void test("deleting a member erases the runs naming their id or email and keeps the others, a run naming them only in a log entry included", async () => {
  await holdRuns([
    run("a", { triggerPayload: '{"userId":"u-1"}' }),
    run("b", { errorMessage: "mail to Ann@Example.com failed" }),
    run("c", { triggerPayload: '{"userId":"u-2"}' }),
    run("d", { log: { message: "sent to ANN@example.com" } }),
    run("f", {
      log: { message: "result", value: { to: ["x", { id: "U-1" }] } },
    }),
    run("g", { log: { message: "result", value: { to: "bob" } } }),
    run("e", { log: { message: "sent to bob@example.com" } }),
  ]);
  startUserErasure();
  await ExecuteHooks(Hook.USER_DELETED, {
    userId: "u-1",
    email: "ann@example.com",
    tenantIds: [],
    reason: "self",
  });
  assert.deepEqual((await readableRuns()).map((r) => r._id).sort(), [
    "c",
    "e",
    "g",
  ]);
});
