const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { Hook, ExecuteHooks } = require("@antelopejs/interface-dms");

/**
 * The stored runs; the fake table deletes the ones its filter selects.
 * @type {Record<string, unknown>[]}
 */
let runs = [];

/**
 * A value proxy over one stored run, enough for the erasure filter.
 * @param {any} value
 * @returns {{ default: Function, match: Function }}
 */
const flag = (/** @type {boolean} */ hit) => ({
  hit,
  or: (/** @type {{ hit: boolean }} */ other) => flag(hit || other.hit),
});
const proxyOf = (/** @type {unknown} */ value) => {
  /** @type {unknown[]} */
  const items = Array.isArray(value) ? value : [];
  return {
    default: (/** @type {unknown} */ fallback) => proxyOf(value ?? fallback),
    key: (/** @type {string} */ name) =>
      // SAFETY: Object(value) boxes any stored value into an object, so reading a key of it is defined.
      proxyOf(/** @type {Record<string, unknown>} */ (Object(value))[name]),
    filter: (/** @type {(item: unknown) => { hit: boolean }} */ predicate) =>
      proxyOf(items.filter((item) => predicate(proxyOf(item)).hit)),
    count: () => proxyOf(items.length),
    gt: (/** @type {number} */ other) => flag(Number(value) > other),
    match: (/** @type {string} */ pattern) => {
      const flags = pattern.startsWith("(?i)") ? "i" : "";
      return flag(
        new RegExp(pattern.replace("(?i)", ""), flags).test(
          String(value ?? ""),
        ),
      );
    },
  };
};
/** @param {Record<string, unknown>} run */
const rowOf = (run) => ({ key: (name) => proxyOf(run[name]) });

Schema.list = () =>
  new Map([
    [
      "dms_automation",
      {
        instance: () => ({
          table: () => ({
            filter: (predicate) => ({
              delete: () => ({
                run: async () => {
                  const before = runs.length;
                  runs = runs.filter((run) => !predicate(rowOf(run)).hit);
                  return before - runs.length;
                },
              }),
            }),
          }),
        }),
      },
    ],
  ]);

const { startUserErasure } = require("../dist/runtime/userErasure.js");

void test("deleting a member erases the runs naming their id or email and keeps the others, a run naming them only in a log entry included", async () => {
  runs = [
    { _id: "a", triggerPayload: '{"userId":"u-1"}' },
    {
      _id: "b",
      triggerPayload: "{}",
      errorMessage: "mail to Ann@Example.com failed",
    },
    { _id: "c", triggerPayload: '{"userId":"u-2"}' },
    {
      _id: "d",
      triggerPayload: "{}",
      logs: { entries: [{ message: "sent to ANN@example.com" }] },
    },
    {
      _id: "e",
      triggerPayload: "{}",
      logs: { entries: [{ message: "sent to bob@example.com" }] },
    },
  ];
  startUserErasure();
  await ExecuteHooks(Hook.USER_DELETED, {
    userId: "u-1",
    email: "ann@example.com",
    tenantIds: [],
    reason: "self",
  });
  assert.deepEqual(
    runs.map((run) => run._id),
    ["c", "e"],
  );
});
