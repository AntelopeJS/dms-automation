const assert = require("node:assert/strict");
const { test } = require("node:test");
const fc = require("fast-check");
const {
  attentionRows,
  healthHero,
  PROCEDURE_COUNT_LINES,
  procedureCounts,
  RECENT_RUNS,
  recentRunItems,
  runsPerDayChart,
  triggerCounts,
} = require("../dist/stats/overview.js");
const { store } = require("./helpers/stats-database.cjs");
const { filtersOf, readsOf } = require("./helpers/event-store.cjs");
const {
  getProceduresSummary,
  loadStatsContext,
} = require("../dist/db/models/stats.model.js");

const HOUR = 3600 * 1000;
const NOW = new Date("2026-10-07T12:00:00Z");
/** @param {number} hours */
const ago = (hours) => new Date(NOW.getTime() - hours * HOUR);

const GRAPH = {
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
};

/**
 * @typedef {{
 *   procedure: Pick<
 *     import("../dist/db/tables/procedure.table.js").Procedure,
 *     "_id" | "name" | "enabled" | "graph"
 *   >;
 *   graph: typeof GRAPH;
 *   triggers: import("../dist/runtime/describe.js").TriggerSummary[];
 * }} FixtureProcedure
 */

/**
 * @typedef {{
 *   _id: string;
 *   procedureId: string;
 *   status: string;
 *   startedAt: Date;
 *   endedAt: Date;
 *   procedureName?: string;
 * }} FixtureRun
 */

/**
 * @param {string} id
 * @param {string} name
 * @param {boolean} [enabled]
 * @returns {FixtureProcedure}
 */
function procedure(id, name, enabled = true) {
  return {
    procedure: { _id: id, name, enabled, graph: JSON.stringify(GRAPH) },
    graph: GRAPH,
    triggers: [{ nodeId: "t", typeId: "manual", typeName: "Manual" }],
  };
}

let runId = 0;
/**
 * @param {string} procedureId
 * @param {string} status
 * @param {number} hoursAgo
 * @param {Partial<FixtureRun>} [extra]
 * @returns {FixtureRun}
 */
const run = (procedureId, status, hoursAgo, extra = {}) => ({
  _id: `r${++runId}`,
  procedureId,
  status,
  startedAt: ago(hoursAgo),
  endedAt: new Date(ago(hoursAgo).getTime() + 100),
  ...extra,
});

/**
 * The stats context of a database holding these procedures and runs, every
 * run read whatever its age.
 * @param {FixtureProcedure[]} procedures
 * @param {FixtureRun[]} runs
 */
async function context(procedures, runs) {
  await store(
    procedures.map((p) => p.procedure),
    runs,
  );
  return await loadStatsContext(new Date(0), NOW);
}

const day = { from: ago(24), to: NOW };
const week = { from: ago(7 * 24), to: NOW };

void test("the health line's degraded state follows the window", async () => {
  const ctx = await context(
    [procedure("p", "Export")],
    [run("p", "failed", 72), run("p", "ok", 2)],
  );
  assert.equal((await healthHero(ctx, week)).state, "degraded");
  assert.equal((await healthHero(ctx, day)).state, "healthy");
});

void test("the health line names failing procedures in the attention order", async () => {
  const ctx = await context(
    [procedure("a", "Once"), procedure("b", "Thrice")],
    [
      run("a", "failed", 1),
      run("b", "failed", 3),
      run("b", "failed", 2),
      run("b", "failed", 1),
    ],
  );
  const hero = await healthHero(ctx, day);
  assert.deepEqual(
    hero.failing.map((f) => f.name),
    ["Thrice", "Once"],
  );
  assert.deepEqual(
    (await attentionRows(ctx)).items.map((r) => r.name),
    ["Thrice", "Once"],
  );
  assert.equal(hero.lastFailure.procedureId, "b");
});

void test("needs attention shows five rows and counts them all", async () => {
  const procedures = Array.from({ length: 7 }, (_, i) =>
    procedure(`p${i}`, `Job ${i}`),
  );
  const ctx = await context(
    procedures,
    procedures.map((p) => run(p.procedure._id, "failed", 1)),
  );
  const list = await attentionRows(ctx);
  assert.equal(list.items.length, 5);
  assert.equal(list.total, 7);
});

void test("the procedure counts add up to the total, one line per state", async () => {
  const ctx = await context(
    [
      procedure("f", "Failing"),
      procedure("d", "Degraded"),
      procedure("h", "Healthy"),
      procedure("x", "Draft", false),
    ],
    [
      run("f", "failed", 1),
      run("d", "failed", 3),
      run("d", "ok", 1),
      run("h", "ok", 1),
    ],
  );
  const counts = await procedureCounts(ctx, "/procedures");
  assert.deepEqual(
    counts.map((c) => `${c.id}=${c.value}`),
    ["total=4", "failing=1", "degraded=1", "healthy=1", "paused=0", "draft=1"],
  );
  const [total, ...states] = counts;
  assert.equal(
    states.reduce((sum, c) => sum + c.value, 0),
    total.value,
  );
  assert.equal(counts[2].to, "/procedures?tab=degraded");
});

void test("the overview's lists send as many lines as their skeletons draw", async () => {
  assert.equal(
    (await procedureCounts(await context([], []), "/procedures")).length,
    PROCEDURE_COUNT_LINES,
  );
  const runs = Array.from({ length: RECENT_RUNS + 3 }, (_, i) =>
    run("p", "ok", i + 1),
  );
  const ctx = await context([procedure("p", "Sync")], runs);
  assert.equal((await recentRunItems(ctx, "/trace")).length, RECENT_RUNS);
});

void test("a run of a deleted procedure keeps its name", async () => {
  const ctx = await context(
    [],
    [run("gone", "ok", 1, { procedureName: "Old sync" })],
  );
  const [item] = await recentRunItems(ctx, "/trace");
  assert.equal(item.title, "$dms_automation.feed.deletedProcedureNamed");
  assert.equal(item.params.name, "Old sync");
});

void test("a recent run shows its duration as the run list does, and says so when it failed without a message", async () => {
  const lasting = (/** @type {number} */ hours, /** @type {number} */ ms) =>
    run("p", "failed", hours, {
      endedAt: new Date(ago(hours).getTime() + ms),
    });
  const ctx = await context(
    [procedure("p", "Sync")],
    [
      lasting(1, 640),
      lasting(2, 2449),
      lasting(3, 59_960),
      lasting(4, 126_000),
    ],
  );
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
  assert.deepEqual(items[0].params.error, {
    key: "dms_automation.procedures.detail.runFailed",
  });
});

void test("the runs chart buckets on the hour, without a comparison", async () => {
  await context(
    [procedure("p", "Sync")],
    [run("p", "ok", 1), run("p", "failed", 1), run("p", "ok", 30)],
  );
  const chart = await runsPerDayChart({
    from: new Date(ago(24).getTime() + 7 * 60 * 1000),
    to: NOW,
  });
  assert.equal(chart.value, 2);
  assert.equal(chart.series[0].data[0].x, ago(24).toISOString());
  assert.equal("comparisonSeries" in chart, false);
  assert.equal("delta" in chart, false);
  assert.equal("previousValue" in chart, false);
});

void test("the runs chart draws the period before, bucket by bucket", async () => {
  const before = [
    ...Array.from({ length: 12 }, () => run("p", "ok", 30)),
    run("p", "failed", 26),
    run("p", "ok", 26),
  ];
  const now = Array.from({ length: 9 }, () => run("p", "ok", 1));
  await context([procedure("p", "Sync")], [...before, ...now]);
  const chart = await runsPerDayChart({
    from: ago(24),
    to: NOW,
    compareFrom: ago(48),
    compareTo: ago(24),
  });
  assert.equal(chart.value, 9);
  assert.equal(chart.previousValue, 14);
  assert.equal(chart.delta, -35.7);
  const { comparisonSeries } = chart;
  assert.ok(comparisonSeries);
  const [compared] = comparisonSeries;
  assert.equal(compared.type, "line");
  assert.equal(compared.name, "$dms_automation.overview.comparedRuns");
  assert.deepEqual(
    compared.data.map((p) => p.x),
    chart.series[0].data.map((p) => p.x),
  );
  assert.equal(compared.data[18].y, 12);
  assert.equal(compared.data[22].y, 2);
  assert.equal(
    compared.data.reduce((sum, p) => sum + p.y, 0),
    14,
  );
});

void test("the runs chart compares with the same window a year earlier", async () => {
  const YEAR = 365 * 24 * HOUR;
  /**
   * @param {string} status
   * @param {number} hoursAgo
   */
  const yearAgo = (status, hoursAgo) => {
    const r = run("p", status, hoursAgo);
    r.startedAt = new Date(r.startedAt.getTime() - YEAR);
    r.endedAt = new Date(r.endedAt.getTime() - YEAR);
    return r;
  };
  const lastYear = Array.from({ length: 20 }, () => yearAgo("ok", 3));
  const dayBefore = Array.from({ length: 5 }, () => run("p", "ok", 30));
  const now = Array.from({ length: 10 }, () => run("p", "failed", 3));
  await context([procedure("p", "Sync")], [...lastYear, ...dayBefore, ...now]);
  const chart = await runsPerDayChart({
    from: ago(24),
    to: NOW,
    compareFrom: new Date(ago(24).getTime() - YEAR),
    compareTo: new Date(NOW.getTime() - YEAR),
  });
  assert.equal(chart.previousValue, 20);
  assert.equal(chart.delta, -50);
  const { comparisonSeries } = chart;
  assert.ok(comparisonSeries);
  const [compared] = comparisonSeries;
  assert.equal(compared.data[21].y, 20);
  assert.equal(
    compared.data.reduce((sum, p) => sum + p.y, 0),
    20,
  );
});

void test("too few compared runs: the line, but no change to read", async () => {
  await context(
    [procedure("p", "Sync")],
    [run("p", "ok", 30), run("p", "ok", 1), run("p", "ok", 2)],
  );
  const chart = await runsPerDayChart({
    from: ago(24),
    to: NOW,
    compareFrom: ago(48),
    compareTo: ago(24),
  });
  assert.equal(chart.previousValue, 1);
  assert.equal("delta" in chart, false);
  assert.equal(chart.comparisonSeries.length, 1);
});

void test("a streak longer than the newest runs counts the failure ordered before the run it ties with", async () => {
  const tied = [
    run("p", "failed", 30, { _id: "tied-2" }),
    run("p", "ok", 30, { _id: "tied-1" }),
  ];
  const later = Array.from({ length: 13 }, (_, i) =>
    run("p", "failed", 20 - i),
  );
  const ctx = await context([procedure("p", "Export")], [...tied, ...later]);
  const [row] = (await attentionRows(ctx)).items;
  assert.equal(row?.streak, 14);
  assert.equal(row?.since, ago(30).toISOString());
});

void test("the overview's answers read the store as often for 40 procedures as for 4", async () => {
  /** @param {number} count */
  const readsFor = async (count) => {
    const procedures = Array.from({ length: count }, (_, i) =>
      procedure(`p${i}`, `Job ${i}`),
    );
    const runs = procedures.flatMap(({ procedure: { _id } }, i) => [
      run(_id, "ok", 30),
      ...Array.from({ length: i % 4 === 0 ? 14 : 1 }, (_, n) =>
        run(_id, i % 4 === 3 ? "ok" : "failed", 20 - n),
      ),
    ]);
    await store(
      procedures.map((p) => p.procedure),
      runs,
    );
    const load = () => loadStatsContext(new Date(0), NOW);
    return {
      health: await readsOf(async () => healthHero(await load(), day)),
      attention: await readsOf(async () => attentionRows(await load())),
      counts: await readsOf(async () => procedureCounts(await load(), "/p")),
      list: await readsOf(() => getProceduresSummary(NOW)),
    };
  };
  assert.deepEqual(await readsFor(40), await readsFor(4));
});

/** Runs of three procedures, crowded on a few minutes so that many tie. */
const crowdedRuns = fc.array(
  fc.record({
    procedureId: fc.constantFrom("busy", "busy", "busy", "rare", "other"),
    status: fc.constantFrom("failed", "failed", "failed", "ok"),
    minutesAgo: fc.integer({ min: 1, max: 25 }),
    kind: fc.constantFrom("run", "run", "run", "rerun", "test"),
  }),
  { maxLength: 60 },
);

void test("each procedure keeps its own last runs, streak and last failure", async function () {
  if ("timeout" in this) this.timeout(0);
  const ids = ["busy", "rare", "other", "never"];
  await fc.assert(
    fc.asyncProperty(crowdedRuns, async (drawn) => {
      const runs = drawn.map(({ minutesAgo, kind, ...r }, i) =>
        run(r.procedureId, r.status, minutesAgo / 60, {
          _id: `r${String(i).padStart(2, "0")}`,
          kind,
        }),
      );
      const ctx = await context(
        ids.map((id) => procedure(id, id)),
        runs,
      );
      const { items } = await attentionRows(ctx);
      const rows = await getProceduresSummary(NOW);
      for (const id of ids) {
        const own = runs
          .filter((r) => r.procedureId === id && r.kind !== "test")
          .sort(
            (a, b) => b.startedAt - a.startedAt || (a._id < b._id ? 1 : -1),
          );
        const firstOther = own.findIndex((r) => r.status !== "failed");
        const streak = firstOther === -1 ? own : own.slice(0, firstOther);
        const since = streak.at(-1)?.startedAt.toISOString() ?? null;
        const row = rows.find((r) => r.procedureId === id);
        assert.equal(row?.lastRunId, own[0]?._id ?? null);
        assert.equal(row?.failingSince, since);
        assert.deepEqual(
          row?.lastRuns.map((r) => r.runId),
          own
            .slice(0, 12)
            .map((r) => r._id)
            .reverse(),
        );
        const lastFailed = own.find((r) => r.status === "failed");
        const item = items.find((r) => r.procedureId === id);
        assert.equal(item?.lastFailure?.runId, lastFailed?._id);
        if (item) assert.equal(item.streak, streak.length);
      }
    }),
    { numRuns: 60 },
  );
});

void test("a procedure's row is the same whether the store holds few runs or many", async function () {
  if ("timeout" in this) this.timeout(0);
  const ids = ["busy", "rare", "other", "never"];
  const ofDeleted = Array.from({ length: ids.length * 200 }, (_, i) =>
    run("deleted", "failed", 1, { _id: `deleted${i}` }),
  );
  await fc.assert(
    fc.asyncProperty(crowdedRuns, async (drawn) => {
      const runs = drawn.map(({ minutesAgo, kind, ...r }, i) =>
        run(r.procedureId, r.status, minutesAgo / 60, { _id: `r${i}`, kind }),
      );
      /** @param {FixtureRun[]} held */
      const answers = async (held) => {
        const ctx = await context(
          ids.map((id) => procedure(id, id)),
          held,
        );
        return [await attentionRows(ctx), await getProceduresSummary(NOW)];
      };
      assert.deepEqual(
        await answers([...runs, ...ofDeleted]),
        await answers(runs),
      );
    }),
    { numRuns: 30 },
  );
});

void test("150 failing procedures keep their streaks, without a read that lists dates, ids or more than 100 conditions", async () => {
  const procedures = Array.from({ length: 150 }, (_, i) =>
    procedure(`p${i}`, `Job ${i}`),
  );
  const streakOf = (/** @type {number} */ i) => 1 + (i % 4);
  await store(
    procedures.map((p) => p.procedure),
    procedures.flatMap(({ procedure: { _id } }, i) => [
      run(_id, "ok", 30),
      ...Array.from({ length: streakOf(i) }, (_, n) =>
        run(_id, "failed", n + 1, { errorMessage: "refused" }),
      ),
    ]),
  );
  /** @type {Awaited<ReturnType<typeof healthHero>>["failing"]} */
  let failing = [];
  const filters = await filtersOf(async () => {
    const ctx = await loadStatsContext(new Date(0), NOW);
    ({ failing } = await healthHero(ctx, day));
    await getProceduresSummary(NOW);
  });
  assert.deepEqual(
    Object.fromEntries(failing.map((f) => [f.procedureId, f.streak])),
    Object.fromEntries(
      procedures.map((p, i) => [p.procedure._id, streakOf(i)]),
    ),
  );
  const costly = filters.flatMap((filter) => {
    const lists = filter.match(/"field":"\w+","op":"in"/g) ?? [];
    const named = filter.match(/"field":"(?:procedureId|_id)","op":"eq"/g);
    return named && named.length > 100
      ? [...lists, `${named.length} named at once`]
      : lists;
  });
  assert.deepEqual(costly, []);
});

void test("needs attention reads degraded over the period it is given", async () => {
  const ctx = await context(
    [procedure("p", "Export")],
    [run("p", "failed", 72), run("p", "ok", 2)],
  );
  assert.equal((await attentionRows(ctx)).total, 1);
  assert.equal((await attentionRows(ctx, ago(24))).total, 0);
});

void test("a sliding period ends at the request, its comparison with it", () => {
  const { periodWindow } = require("../dist/routes/stats.js");
  const query = {
    from: ago(24).toISOString(),
    to: NOW.toISOString(),
    compareFrom: ago(48).toISOString(),
    compareTo: ago(24).toISOString(),
  };
  const later = new Date(NOW.getTime() + 50 * 1000);
  const sliding = periodWindow({ ...query, preset: "last-24h" }, later);
  assert.equal(sliding.to.getTime(), later.getTime());
  assert.equal(sliding.from.getTime(), ago(24).getTime() + 50 * 1000);
  assert.equal(sliding.compareTo.getTime(), ago(24).getTime() + 50 * 1000);
  const week = periodWindow({ ...query, preset: "last-7-days" }, later);
  assert.equal(week.to.getTime(), NOW.getTime());
});

void test("the compared window is the one the scope resolved, a year back too", () => {
  const { periodWindow } = require("../dist/routes/stats.js");
  const YEAR = 365 * 24 * 3600 * 1000;
  const query = {
    from: ago(24).toISOString(),
    to: NOW.toISOString(),
    compareFrom: new Date(ago(24).getTime() - YEAR).toISOString(),
    compareTo: new Date(NOW.getTime() - YEAR).toISOString(),
    comparison: "previous-year",
  };
  const week = periodWindow({ ...query, preset: "last-7-days" }, NOW);
  assert.equal(week.compareFrom.getTime(), ago(24).getTime() - YEAR);
  assert.equal(week.compareTo.getTime(), NOW.getTime() - YEAR);
  const later = new Date(NOW.getTime() + 50 * 1000);
  const sliding = periodWindow({ ...query, preset: "last-24h" }, later);
  assert.equal(sliding.compareTo.getTime(), later.getTime() - YEAR);
});

void test("no comparison: no compared window, whatever dates come with it", () => {
  const { periodWindow } = require("../dist/routes/stats.js");
  const window = periodWindow({
    from: ago(24).toISOString(),
    to: NOW.toISOString(),
    compareFrom: ago(48).toISOString(),
    compareTo: ago(24).toISOString(),
    comparison: "none",
  });
  assert.equal(window.compareFrom, undefined);
  assert.equal(window.compareTo, undefined);
  assert.doesNotThrow(() =>
    periodWindow({
      from: ago(24).toISOString(),
      compareFrom: "garbage",
      comparison: "none",
    }),
  );
});

void test("a period that cannot be read is refused", () => {
  const { periodWindow } = require("../dist/routes/stats.js");
  /** @param {import("../dist/routes/stats.js").PresetQuery} query */
  const refused = (query) =>
    assert.throws(
      () => periodWindow(query),
      (e) => e.status === 400,
    );
  refused({ from: "garbage" });
  refused({ from: "1700-01-01T00:00:00Z" });
  refused({ from: NOW.toISOString(), to: ago(24).toISOString() });
});

void test("a bare date parameter is refused, not read as a date", () => {
  const { periodWindow } = require("../dist/routes/stats.js");
  for (const name of ["from", "to"]) {
    assert.throws(
      () => periodWindow({ [name]: true }, NOW),
      (e) =>
        e.status === 400 &&
        String(e.body).includes(`\\"${name}\\" is not a date`),
    );
  }
});

void test("by trigger counts a procedure once per trigger type", () => {
  const twoEvents = procedure("p", "Two events");
  twoEvents.triggers = [
    { nodeId: "a", typeId: "verify.event", typeName: "Fixture event" },
    { nodeId: "b", typeId: "verify.event", typeName: "Fixture event" },
    { nodeId: "c", typeId: "manual", typeName: "Manual" },
  ];
  const procedures = [twoEvents, procedure("q", "Manual only")];
  assert.deepEqual(triggerCounts({ procedures }), [
    { id: "manual", title: "Manual", value: 2 },
    { id: "verify.event", title: "Fixture event", value: 1 },
  ]);
});
