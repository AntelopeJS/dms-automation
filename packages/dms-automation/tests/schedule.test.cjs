const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mock, test } = require("node:test");
const { nextOccurrence } = require("../dist/runtime/schedule.js");
const {
  cronProblem,
  cronTrigger,
} = require("../dist/runtime/builtins/triggers/cron.js");
const { retentionCutoff } = require("../dist/runtime/retention.js");

/** @param {string} s */
const at = (s) => new Date(s);

/**
 * When a schedule next fires, asked at `now` in the server's time zone.
 * @param {string} expression
 * @param {string} now
 */
function nextAt(expression, now) {
  mock.timers.enable({ apis: ["Date"], now: at(now) });
  try {
    return nextOccurrence(expression)?.toISOString();
  } finally {
    mock.timers.reset();
  }
}

/** @param {string} s */
const iso = (s) => at(s).toISOString();

void test("the next occurrence of common schedules", () => {
  const now = "2026-10-07T10:07:30";
  assert.equal(nextAt("*/15 * * * *", now), iso("2026-10-07T10:15:00"));
  assert.equal(nextAt("0 2 * * *", now), iso("2026-10-08T02:00:00"));
  assert.equal(nextAt("0 9 * * 1", now), iso("2026-10-12T09:00:00"));
  assert.equal(nextAt("0 9 * * mon", now), iso("2026-10-12T09:00:00"));
  assert.equal(nextAt("30 0 9 1 * *", now), iso("2026-11-01T09:00:30"));
});

void test("a schedule with seconds fires within the minute", () => {
  assert.equal(
    nextAt("*/20 * * * * *", "2026-10-07T10:07:40"),
    iso("2026-10-07T10:08:00"),
  );
  assert.equal(
    nextAt("*/15 * * * *", "2026-10-07T10:15:00"),
    iso("2026-10-07T10:30:00"),
  );
});

void test("the next occurrence is the one the scheduler fires at", () => {
  const now = "2026-10-07T10:07:30";
  assert.equal(
    nextAt("0 9 13 * 5", now),
    iso("2026-11-13T09:00:00"),
    "a day of the month and a day of the week: a Friday the 13th",
  );
  assert.equal(nextAt("@daily", now), iso("2026-10-08T00:00:00"));
  assert.equal(nextAt("0 9 * * fri-mon", now), iso("2026-10-09T09:00:00"));
  assert.equal(nextAt("0 9 L * *", now), iso("2026-10-31T09:00:00"));
});

void test("the next occurrence crosses the autumn clock change", () => {
  const script = `
    const { mock } = require("node:test");
    const schedule = require(${JSON.stringify(require.resolve("../dist/runtime/schedule.js"))});
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-24T12:00:00Z") });
    console.log(schedule.nextOccurrence("0 9 * * *")?.toISOString());
  `;
  const shown = execFileSync(process.execPath, ["-e", script], {
    env: { ...process.env, TZ: "Europe/Brussels" },
    encoding: "utf8",
  });
  assert.equal(shown.trim(), "2026-10-25T08:00:00.000Z");
});

void test("an invalid expression has no occurrence", () => {
  assert.equal(nextOccurrence("not a cron"), undefined);
  assert.equal(nextOccurrence("61 * * * *"), undefined);
  assert.equal(nextOccurrence("0 0 30 2 *"), undefined);
});

void test("a schedule is valid when it can fire, whatever its number of fields", () => {
  for (const cron of ["61 * * * *", "0 0 30 2 *", "a b c d e"]) {
    assert.equal(cronProblem(cron)?.code, "cronInvalid", cron);
  }
  for (const cron of ["0 9 * * mon-fri", "0 0 * * 7", "*/10 * * * * *"]) {
    assert.equal(cronProblem(cron), undefined, cron);
  }
});

void test("a schedule still fires when the server was busy at its time", async (t) => {
  const due = at("2026-10-08T02:00:00").getTime();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: due - 1000 });
  let fired = 0;
  const task = await cronTrigger.activate({ cron: "0 2 * * *" }, () => {
    fired += 1;
  });
  t.after(async () => {
    mock.timers.reset();
    await cronTrigger.deactivate(task);
  });

  mock.timers.setTime(due + 4000);
  mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(fired, 1);
});

void test("retention cuts off the runs older than the given days", () => {
  const now = at("2026-10-31T00:00:00Z");
  assert.deepEqual(retentionCutoff(30, now), at("2026-10-01T00:00:00Z"));
});
