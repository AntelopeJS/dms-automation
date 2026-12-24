const assert = require("node:assert/strict");
const { test } = require("node:test");
const { holdRuns } = require("./helpers/event-store.cjs");
const { procedureRuns } = require("../dist/db/models/procedure_run.model.js");

const SINCE = new Date("2026-11-09T12:00:00Z");
const at = (/** @type {string} */ iso) => new Date(iso);

/** @type {import("./helpers/event-store.cjs").StoredRun[]} */
const stored = [
  {
    _id: "a",
    procedureId: "P1",
    kind: "run",
    startedAt: at("2026-11-10T00:00:00Z"),
  },
  { _id: "b", procedureId: "P1", kind: "rerun", startedAt: SINCE },
  {
    _id: "c",
    procedureId: "P1",
    kind: "test",
    startedAt: at("2026-11-10T00:00:00Z"),
  },
  {
    _id: "d",
    procedureId: "P1",
    kind: "run",
    startedAt: at("2026-11-09T11:59:59Z"),
  },
  {
    _id: "e",
    procedureId: "P2",
    kind: "run",
    startedAt: at("2026-11-10T00:00:00Z"),
  },
  {
    _id: "f",
    procedureId: "P2",
    kind: "rerun",
    startedAt: at("2026-11-10T01:00:00Z"),
  },
];

/** The count the delete dialog gave before: read the window, keep in JS. */
function oldCount(/** @type {string} */ id) {
  const window = stored.filter((r) => r.startedAt && r.startedAt >= SINCE);
  return window.filter((r) => r.procedureId === id && r.kind !== "test").length;
}

void test("the delete dialog counts one procedure's production runs in the query, as the JS count did", async () => {
  await holdRuns(stored);
  for (const id of ["P1", "P2", "P3"]) {
    assert.equal(
      await procedureRuns.countForStats({ from: SINCE, procedureId: id }),
      oldCount(id),
      id,
    );
  }
  assert.equal(
    await procedureRuns.countForStats({ from: SINCE, procedureId: "P1" }),
    2,
  );
});
