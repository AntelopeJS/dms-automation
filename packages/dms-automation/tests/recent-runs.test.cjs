const assert = require("node:assert/strict");
const { test } = require("node:test");
const { recentRunItems } = require("../dist/stats/overview.js");
const { loadStatsContext } = require("../dist/db/models/stats.model.js");
const { store } = require("./helpers/stats-database.cjs");

const NOW = new Date("2026-10-07T12:00:00Z");

/** A run that failed without a message. @param {number} hoursAgo @param {number} durationMs */
function failedRun(hoursAgo, durationMs) {
  const startedAt = new Date(NOW.getTime() - hoursAgo * 3_600_000);
  return {
    _id: `r${hoursAgo}`,
    procedureId: "p",
    status: "failed",
    startedAt,
    endedAt: new Date(startedAt.getTime() + durationMs),
  };
}

void test("a recent run shows its duration as the run list does, and says so when it failed without a message", async () => {
  const graph = JSON.stringify({ nodes: [], triggerEdges: [], dataEdges: [] });
  await store(
    [{ _id: "p", name: "Sync", enabled: true, graph }],
    [
      failedRun(1, 640),
      failedRun(2, 2449),
      failedRun(3, 59_960),
      failedRun(4, 126_000),
    ],
  );
  const ctx = await loadStatsContext(new Date(0), NOW);
  const items = await recentRunItems(ctx, "/trace");
  const minutes = (/** @type {number} */ m, /** @type {number} */ seconds) => ({
    key: "dms_automation.feed.minutes",
    params: { minutes: m, seconds },
  });
  assert.deepEqual(
    items.map(({ params }) => params.duration),
    [
      "640 ms",
      { key: "dms_automation.feed.seconds", params: { seconds: 2.4 } },
      minutes(1, 0),
      minutes(2, 6),
    ],
  );
  assert.deepEqual(items[0]?.params.error, {
    key: "dms_automation.procedures.detail.runFailed",
  });
});
