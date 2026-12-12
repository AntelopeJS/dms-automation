const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Schema } = require("@antelopejs/interface-database");
const { Hook, ExecuteHooks } = require("@antelopejs/interface-dms");

/**
 * @typedef {{
 *   _id: string;
 *   triggerPayload?: string;
 *   errorMessage?: string;
 *   logs?: { entries: { message: string; value?: unknown }[] };
 * }} StoredRun
 */

/** The stored runs; the fake table deletes the ones its filter selects. @type {StoredRun[]} */
let runs = [];

/** @param {boolean} hit */
const flag = (hit) => ({
  hit,
  or: (/** @type {{ hit: boolean }} */ other) => flag(hit || other.hit),
});

/** A value proxy over a stored string, enough for the erasure filter. */
const textOf = (/** @type {string | undefined} */ value) => ({
  eq: (/** @type {string} */ other) => flag(value === other),
  default: (/** @type {string} */ fallback) => textOf(value ?? fallback),
  match: (/** @type {string} */ pattern) => {
    const flags = pattern.startsWith("(?i)") ? "i" : "";
    return flag(
      new RegExp(pattern.replace("(?i)", ""), flags).test(value ?? ""),
    );
  },
});

/** A value proxy over the log entries of a stored run. */
const entriesOf = (
  /** @type {{ message: string; value?: unknown }[]} */ entries,
) => ({
  default: () => entriesOf(entries),
  filter: (
    /** @type {(entry: { key: (name: "message") => ReturnType<typeof textOf>; hasfields: (name: "value") => { hit: boolean } }) => { hit: boolean }} */ predicate,
  ) =>
    entriesOf(
      entries.filter(
        (entry) =>
          predicate({
            key: () => textOf(entry.message),
            hasfields: () => flag(entry.value !== undefined),
          }).hit,
      ),
    ),
  count: () => ({ gt: (/** @type {number} */ n) => flag(entries.length > n) }),
});

/** @param {StoredRun} run */
const rowOf = (run) => ({
  key: (/** @type {"triggerPayload" | "errorMessage" | "logs"} */ name) =>
    name === "logs"
      ? { key: () => entriesOf(run.logs?.entries ?? []) }
      : textOf(run[name]),
});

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
              pluck: () => ({
                run: async () =>
                  runs.filter((run) => predicate(rowOf(run)).hit),
              }),
              update: () => ({ run: async () => 0 }),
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
      _id: "f",
      triggerPayload: "{}",
      logs: {
        entries: [{ message: "result", value: { to: ["x", { id: "U-1" }] } }],
      },
    },
    {
      _id: "g",
      triggerPayload: "{}",
      logs: { entries: [{ message: "result", value: { to: "bob" } }] },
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
    ["c", "g", "e"],
  );
});
