const assert = require("node:assert/strict");
const { test } = require("node:test");
const { holdRuns } = require("./helpers/event-store.cjs");
const {
  kpiPayload,
  bucketStarts,
  isKpiMetric,
  MIN_COMPARED_RUNS,
} = require("../dist/stats/kpi.js");
const {
  comparedTally,
  windowTally,
} = require("../dist/db/models/window_tally.model.js");

const HOUR = 3600 * 1000;
const to = new Date("2026-10-07T12:00:00Z");
const from = new Date(to.getTime() - 24 * HOUR);
const compareTo = new Date(from.getTime() - 1);
const compareFrom = new Date(compareTo.getTime() - 24 * HOUR);
const window = { from, to, compareFrom, compareTo };

let runId = 0;
/**
 * @param {import("@antelopejs/interface-dms-automation").ProcedureRunStatus} status
 * @param {number} hoursBeforeTo
 * @param {number} [durationMs]
 */
const run = (status, hoursBeforeTo, durationMs = 1000) => {
  const startedAt = new Date(to.getTime() - hoursBeforeTo * HOUR);
  return {
    _id: `r${++runId}`,
    procedureId: "p",
    status,
    startedAt,
    endedAt: new Date(startedAt.getTime() + durationMs),
    durationMs,
  };
};

/**
 * `count` runs of `status` in the compared window (24 to 48 h ago).
 * @param {import("@antelopejs/interface-dms-automation").ProcedureRunStatus} status
 * @param {number} count
 */
const earlier = (status, count) =>
  Array.from({ length: count }, (_, i) => run(status, 25 + i * 0.5));

/**
 * A KPI's payload over stored runs. Counted by status, or by duration as the
 * 95th percentile needs them, the runs give the same figure.
 * @param {import("../dist/stats/kpi.js").KpiMetric} metric
 * @param {ReturnType<typeof run>[]} all
 * @param {import("../dist/db/models/stats.model.js").StatsWindow} w
 */
async function payloadOf(metric, all, w) {
  await holdRuns(all);
  /** @param {boolean} durations */
  const read = async (durations) =>
    kpiPayload(
      metric,
      await windowTally(w, durations),
      await comparedTally(w, durations),
    );
  const byDuration = await read(true);
  if (metric !== "duration-p95") {
    assert.deepEqual(await read(false), byDuration);
  }
  return byDuration;
}

const runs = [
  run("ok", 1),
  run("ok", 2),
  run("failed", 3),
  run("ok", 4),
  run("ok", 30),
  run("ok", 31),
];

void test("a KPI answers its value, its comparison and a sparkline", async () => {
  const runsKpi = await payloadOf("runs", runs, window);
  assert.equal(runsKpi.value, 4);
  assert.equal(runsKpi.previousValue, 2);
  assert.equal(runsKpi.sparkline.length, 24);
  assert.equal(
    runsKpi.sparkline.reduce((a, b) => a + b, 0),
    4,
  );

  assert.equal((await payloadOf("success-rate", runs, window)).value, 75);
  assert.equal((await payloadOf("failed", runs, window)).value, 1);
  assert.equal((await payloadOf("duration-p95", runs, window)).value, 1000);
});

void test("too few runs to compare with: no change shown", async () => {
  assert.equal((await payloadOf("runs", runs, window)).delta, null);
});

void test("every KPI compares in percent of the previous value", async () => {
  const many = [...runs, ...earlier("ok", 6), ...earlier("failed", 4)];
  const runsKpi = await payloadOf("runs", many, window);
  assert.equal(runsKpi.previousValue, 12);
  assert.equal(runsKpi.delta, -66.7);
  const rate = await payloadOf("success-rate", many, window);
  assert.equal(rate.previousValue, 66.7);
  assert.equal(rate.delta, 12.4);
});

void test("a change from 0 is not a percentage", async () => {
  const before = earlier("ok", MIN_COMPARED_RUNS);
  const failed = await payloadOf("failed", [...runs, ...before], window);
  assert.equal(failed.previousValue, 0);
  assert.equal(failed.delta, null);
  const calm = await payloadOf("failed", [run("ok", 1), ...before], window);
  assert.equal(calm.delta, 0);
});

void test("a window without runs has no rate and no duration, not 0", async () => {
  const empty = await payloadOf("success-rate", [], window);
  assert.equal("value" in empty, false);
  assert.equal("previousValue" in empty, false);
  assert.equal(empty.delta, null);
  assert.deepEqual(empty.sparkline, []);
  assert.equal("value" in (await payloadOf("duration-p95", [], window)), false);
  assert.equal((await payloadOf("runs", [], window)).value, 0);
});

void test("a rate's sparkline carries its value over the hours without runs", async () => {
  const quiet = [run("ok", 1), run("ok", 6)];
  const sparkline = (await payloadOf("success-rate", quiet, window)).sparkline;
  assert.equal(sparkline.length, 24);
  assert.equal(
    sparkline.every((v) => v === 100),
    true,
  );
  assert.equal(
    (await payloadOf("success-rate", runs, window)).sparkline.includes(0),
    true,
  );
});

void test("without a comparison window there is no delta", async () => {
  const answer = await payloadOf("runs", runs, { from, to });
  assert.equal(answer.delta, undefined);
  assert.equal(answer.previousValue, undefined);
});

void test("compared with the same window a year earlier", async () => {
  const YEAR = 365 * 24 * HOUR;
  /**
   * @param {import("@antelopejs/interface-dms-automation").ProcedureRunStatus} status
   * @param {number} hoursBeforeTo
   */
  const yearBack = (status, hoursBeforeTo) => {
    const r = run(status, hoursBeforeTo);
    r.startedAt = new Date(r.startedAt.getTime() - YEAR);
    r.endedAt = new Date(r.endedAt.getTime() - YEAR);
    return r;
  };
  const lastYear = [
    ...Array.from({ length: 15 }, (_, i) => yearBack("ok", 1 + i)),
    ...Array.from({ length: 5 }, (_, i) => yearBack("failed", 16 + i)),
    ...earlier("ok", 10),
  ];
  const now = Array.from({ length: 10 }, (_, i) => run("ok", 1 + i));
  const yearWindow = {
    from,
    to,
    compareFrom: new Date(from.getTime() - YEAR),
    compareTo: new Date(to.getTime() - YEAR),
  };
  const all = [...now, ...lastYear];
  const runsKpi = await payloadOf("runs", all, yearWindow);
  assert.equal(runsKpi.value, 10);
  assert.equal(runsKpi.previousValue, 20);
  assert.equal(runsKpi.delta, -50);
  const rate = await payloadOf("success-rate", all, yearWindow);
  assert.equal(rate.previousValue, 75);
  assert.equal((await payloadOf("failed", all, yearWindow)).previousValue, 5);
  assert.equal(
    runsKpi.sparkline.reduce((a, b) => a + b, 0),
    10,
  );
});

void test("hours start on the hour; windows longer than two days bucket by day", () => {
  const sliding = {
    from: new Date("2026-10-06T12:07:33Z"),
    to: new Date("2026-10-07T12:07:33Z"),
  };
  const starts = bucketStarts(sliding);
  assert.equal(starts[0].toISOString(), "2026-10-06T12:00:00.000Z");
  assert.equal(starts.length, 25);
  const week = { from: new Date(to.getTime() - 7 * 24 * HOUR), to };
  assert.equal(bucketStarts(week).length, 7);
});

void test("runs fall in their bucket, and runs outside the window in none", async () => {
  await holdRuns([...runs, run("ok", 40), run("ok", -1)]);
  for (const durations of [true, false]) {
    const { buckets } = await windowTally({ from, to }, durations);
    assert.equal(buckets.length, 24);
    assert.equal(
      buckets.reduce((n, b) => n + b.total, 0),
      4,
    );
    assert.equal(buckets.at(-1).total, 1);
    assert.equal(buckets.at(-1).ok, 1);
  }
});

void test("days follow the reader's midnight over a change to and from summer time", async () => {
  const timeZone = "Europe/Paris";
  for (const [first, last, midnight] of [
    [
      "2026-10-19T22:00:00Z",
      "2026-10-26T22:59:59.999Z",
      "2026-10-25T23:00:00.000Z",
    ],
    [
      "2026-03-24T23:00:00Z",
      "2026-03-31T21:59:59.999Z",
      "2026-03-30T22:00:00.000Z",
    ],
  ]) {
    const week = { from: new Date(first), to: new Date(last), timeZone };
    const today = new Date(midnight);
    const at = (/** @type {number} */ hours) => ({
      ...run("ok", 0),
      startedAt: new Date(today.getTime() + hours * HOUR),
    });
    await holdRuns([at(0.5), at(12), at(-0.5)]);
    const starts = bucketStarts(week);
    assert.equal(starts.length, 7);
    assert.equal(starts.at(-1).toISOString(), midnight);
    for (const durations of [true, false]) {
      const { total, buckets } = await windowTally(week, durations);
      assert.equal(total.total, 3);
      assert.deepEqual(
        buckets.map((b) => b.total),
        [0, 0, 0, 0, 0, 1, 2],
      );
    }
  }
});

void test("only the known metrics are served", () => {
  assert.equal(isKpiMetric("runs"), true);
  assert.equal(isKpiMetric("anything"), false);
});
