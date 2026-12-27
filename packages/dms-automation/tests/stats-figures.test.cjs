const assert = require("node:assert/strict");
const { test } = require("node:test");
const { store } = require("./helpers/stats-database.cjs");
const {
  getProceduresSummary,
  loadStatsContext,
} = require("../dist/db/models/stats.model.js");
const { attentionRows } = require("../dist/stats/overview.js");

const NOW = new Date("2026-10-07T12:00:00Z");
const GRAPH = JSON.stringify({
  nodes: [
    {
      id: "t",
      kind: "trigger",
      typeId: "manual",
      config: {},
      position: { x: 0, y: 0 },
    },
  ],
  triggerEdges: [],
  dataEdges: [],
});
const PROCEDURE = {
  _id: "p",
  name: "p",
  enabled: true,
  graph: GRAPH,
  revision: 1,
};

/**
 * @param {string} _id
 * @param {string} status
 * @param {number} from Minutes before now it started
 * @param {number} [to] Minutes before now it ended
 */
const run = (_id, status, from, to = from) => ({
  _id,
  procedureId: "p",
  kind: "run",
  status,
  startedAt: new Date(NOW.getTime() - from * 60_000),
  endedAt: new Date(NOW.getTime() - to * 60_000),
  durationMs: (from - to) * 60_000,
});

void test("the list shows a whole success rate as it is, and rounds no failure away", async () => {
  for (const [ok, total, shown] of [
    [29, 50, 0.58],
    [57, 100, 0.57],
    [299, 300, 0.99],
  ]) {
    await store(
      [PROCEDURE],
      Array.from({ length: total }, (_, i) =>
        run(`r${i}`, i < ok ? "ok" : "failed", i + 1),
      ),
    );
    const [row] = await getProceduresSummary(NOW);
    assert.equal(row.successRate, shown, `${ok} of ${total}`);
  }
});

void test("a dismissed procedure comes back when a run in progress at the dismissal fails", async () => {
  const dismissed = {
    ...PROCEDURE,
    attentionDismissedAt: new Date(NOW.getTime() - 30 * 60_000),
  };
  for (const [endedAgo, rows] of [
    [20, 1],
    [35, 0],
  ]) {
    await store(
      [dismissed],
      [run("f", "failed", 40, endedAgo), run("o", "ok", 5)],
    );
    const context = await loadStatsContext(undefined, NOW);
    assert.equal((await attentionRows(context)).total, rows);
  }
});
