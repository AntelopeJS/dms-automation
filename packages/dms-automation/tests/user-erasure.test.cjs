const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { Hook, ExecuteHooks } = require("@antelopejs/interface-dms");

/**
 * The stored runs; the fake table deletes the ones its filter selects.
 * @type {Record<string, string | undefined>[]}
 */
let runs = [];

/**
 * A value proxy over one stored run, enough for the erasure filter.
 * @param {string | undefined} value
 * @returns {{ default: Function, match: Function }}
 */
const proxyOf = (value) => ({
  default: (/** @type {string} */ fallback) => proxyOf(value ?? fallback),
  match: (/** @type {string} */ pattern) => {
    const flags = pattern.startsWith("(?i)") ? "i" : "";
    const hit = new RegExp(pattern.replace("(?i)", ""), flags).test(
      value ?? "",
    );
    return {
      hit,
      or: (/** @type {{ hit: boolean }} */ other) => ({
        hit: hit || other.hit,
      }),
    };
  },
});
/** @param {Record<string, string | undefined>} run */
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

void test("deleting a member erases the runs naming their id or email and keeps the others", async () => {
  runs = [
    { _id: "a", triggerPayload: '{"userId":"u-1"}' },
    {
      _id: "b",
      triggerPayload: "{}",
      errorMessage: "mail to Ann@Example.com failed",
    },
    { _id: "c", triggerPayload: '{"userId":"u-2"}' },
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
    ["c"],
  );
});
