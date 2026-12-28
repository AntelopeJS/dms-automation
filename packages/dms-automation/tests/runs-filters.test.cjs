const assert = require("node:assert/strict");
const { before, test } = require("node:test");
const { setTimeout: pause } = require("node:timers/promises");
const { ImplementInterface } = require("@antelopejs/interface-core");
const { Schema } = require("@antelopejs/interface-database");
const {
  getExporter,
  runExportJobProxy,
} = require("@antelopejs/interface-dms/base/export-jobs");
const { TenantMemberModel } = require("@antelopejs/interface-dms/db");
const {
  ApplyPermissionsResolvers,
} = require("@antelopejs/interface-dms/permissions-resolver");
const {
  CheckTenantAccess,
} = require("@antelopejs/interface-dms/tenant-access");
const {
  filtersOf,
  holdRuns,
  memory,
  untilReadable,
} = require("./helpers/event-store.cjs");

const schema = { instance: () => ({ table: () => ({}) }) };
Schema.list = () =>
  new Map([
    ["dms_automation", schema],
    ["dms-tenant", schema],
  ]);

const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const { procedureRuns } = require("../dist/db/models/procedure_run.model.js");
const {
  listRuns,
  matchOf,
  readProceduresOnce,
} = require("../dist/data/runs-query.js");
const { runRoutes } = require("../dist/data/runs-routes.js");
const { RunsTableAPI } = require("../dist/data/runs-table.js");

/** @typedef {import("./helpers/event-store.cjs").StoredRun} StoredRun */
/** @typedef {import("../dist/data/runs-query.js").RunsFilters} RunsFilters */
/** @typedef {import("../dist/data/runs-query.js").RunsOrder} RunsOrder */

/** The procedures that still exist: `p-gone` was deleted. */
const procedures = [
  { _id: "p-1", name: "Zulu export", version: 3 },
  { _id: "p-2", name: "Billing", version: 1 },
];
ProcedureModel.prototype.named = async (ids) =>
  procedures.filter((p) => !ids || ids.includes(p._id));

TenantMemberModel.prototype.getByUser = async () => undefined;
void ImplementInterface(
  { ApplyPermissionsResolvers, CheckTenantAccess },
  {
    ApplyPermissionsResolvers: async (_user, _tenant, permissions) =>
      permissions,
    CheckTenantAccess: async () => ({ allowed: true }),
  },
);

const SECRET = "shop-SECRET-77";

/**
 * @param {string} _id
 * @param {string} startedAt
 * @param {Partial<StoredRun>} fields
 * @returns {StoredRun}
 */
const run = (_id, startedAt, fields) => ({
  _id,
  startedAt: new Date(startedAt),
  status: "ok",
  kind: "run",
  triggerPayload: "{}",
  ...fields,
});

const RUNS = [
  run("a1", "2026-12-01T23:59:59.999Z", {
    procedureId: "p-1",
    procedureName: "Alpha export",
    durationMs: 900,
    procedureVersion: 2,
    triggerSummary: {
      nodeId: "t",
      typeId: "webhook",
      typeName: "Webhook",
      path: "/Hook.in",
    },
    triggerType: "webhook",
  }),
  run("a2", "2026-12-02T00:00:00.000Z", {
    procedureId: "p-2",
    procedureName: "Billing",
    durationMs: 20,
    status: "failed",
    kind: "rerun",
    errorMessage: "Got a 404 (Not Found)",
    failedStep: { nodeId: "s", label: "Send mail" },
    procedureVersion: 1,
  }),
  run("b1", "2026-12-02T12:00:00.000Z", {
    procedureId: "p-gone",
    procedureName: "Old sync",
    durationMs: 5000,
    kind: "test",
  }),
  run("b2", "2026-12-03T00:00:00.000Z", {
    procedureId: "p-gone",
    procedureName: "Midnight sync",
    durationMs: 100,
    status: "failed",
    errorMessage: `"${SECRET}" is not a valid URL`,
    triggerPayload: JSON.stringify({ query: { token: SECRET } }),
  }),
  run("b3", "2026-12-03T01:00:00.000Z", {
    procedureId: "p-2",
    procedureName: "Billing",
    durationMs: 3,
    status: "failed",
    errorMessage: "not a valid URL",
    triggerPayload: JSON.stringify({ headers: { cookie: "sid=clear-one" } }),
    procedureVersion: 1,
  }),
];

/**
 * The ids a list request answers, in its order.
 * @param {RunsFilters} filters
 * @param {RunsOrder} [order]
 * @param {[offset: number, limit: number]} [page]
 */
async function listed(filters, order = {}, [offset, limit] = [0, 50]) {
  const match = await matchOf(filters, readProceduresOnce());
  const listing = await listRuns(match, order, ["procedureId"]);
  if (offset === 0 && limit === 50) {
    assert.equal(await listing.total(), (await listing.read(0, 50)).length);
    assert.equal(await listing.total(), await procedureRuns.count(match));
  }
  return (await listing.read(offset, limit)).map(({ _id }) => _id);
}

/**
 * The runs one column's filter keeps, the oldest first.
 * @param {string} field
 * @param {string | boolean} value
 * @param {string} [mode]
 */
const filtered = (field, value, mode = "is") =>
  listed(
    { filters: { [field]: [value, mode] } },
    { sortKey: "startedAt", sortDirection: "asc" },
  );

before(async () => {
  await holdRuns(RUNS);
});

void test("a text filter on a run matches the trimmed text, as it is written, without case", async () => {
  assert.deepEqual(await filtered("_id", " A "), ["a1", "a2"]);
  assert.deepEqual(await filtered("_id", "1"), []);
  assert.deepEqual(await filtered("_id", "a."), []);
  assert.deepEqual(await filtered("triggerSummary", " /hook.IN "), ["a1"]);
  assert.deepEqual(await filtered("triggerSummary", "/hook-in"), []);
  assert.deepEqual(await filtered("failedStep", "send"), ["a2"]);
  assert.deepEqual(await filtered("errorMessage", "404 (not"), ["a2"]);
  assert.deepEqual(await filtered("procedureId", " p-1 "), ["a1"]);
  assert.deepEqual(await filtered("procedureId", "p-gone", "is_not"), [
    "a1",
    "a2",
    "b3",
  ]);
  assert.equal((await filtered("procedureId", "  ")).length, RUNS.length);
});

void test("a boolean filter value matches no run's text, and compares as it is on the procedure", async () => {
  await holdRuns([
    ...RUNS,
    run("c1", "2026-12-04T00:00:00Z", {
      procedureId: "p-2",
      errorMessage: "expected true",
      failedStep: { nodeId: "s", label: "true" },
    }),
  ]);
  for (const field of ["_id", "triggerSummary", "failedStep", "errorMessage"]) {
    assert.deepEqual(await filtered(field, true), [], field);
  }
  assert.deepEqual(await filtered("procedureId", true), []);
  assert.equal((await filtered("procedureId", false, "is_not")).length, 6);
  await holdRuns(RUNS);
});

void test("the choices, the version and the emptiness of a column filter the runs", async () => {
  assert.deepEqual(await filtered("status", "failed"), ["a2", "b2", "b3"]);
  assert.deepEqual(await filtered("kind", "run", "is_not"), ["a2", "b1"]);
  assert.deepEqual(await filtered("triggerType", "webhook"), ["a1"]);
  assert.deepEqual(await filtered("triggerType", "", "is_not_empty"), ["a1"]);
  assert.deepEqual(await filtered("procedureVersion", "1", "greater_than"), [
    "a1",
  ]);
  assert.deepEqual(await filtered("procedureVersion", "", "is_empty"), [
    "b1",
    "b2",
  ]);
  assert.deepEqual(await filtered("procedureVersion", "v2"), []);
});

void test("the start filter compares whole days in UTC, and the instant when it has a time", async () => {
  assert.deepEqual(await filtered("startedAt", "2026-12-02"), ["a2", "b1"]);
  assert.deepEqual(
    await filtered("startedAt", "2026-12-01,2026-12-02", "is_between"),
    ["a1", "a2", "b1"],
  );
  assert.deepEqual(await filtered("startedAt", "2026-12-02", "less_than"), [
    "a1",
  ]);
  assert.deepEqual(await filtered("startedAt", "2026-12-02", "greater_than"), [
    "b2",
    "b3",
  ]);
  assert.deepEqual(
    await filtered("startedAt", "2026-12-03T00:00:00.000Z", "greater_than"),
    ["b3"],
  );
  assert.deepEqual(await filtered("startedAt", "someday"), []);
});

void test("the search finds a run by the start of its id, its path, its failed step, its error and its procedure's name now", async () => {
  /** @param {string} search */
  const found = async (search) => (await listed({ search })).sort();
  assert.deepEqual(await found("b1"), ["b1"]);
  assert.deepEqual(await found("hook.in"), ["a1"]);
  assert.deepEqual(await found("SEND"), ["a2"]);
  assert.deepEqual(await found("404"), ["a2"]);
  assert.deepEqual(await found("zulu"), ["a1"]);
  assert.deepEqual(await found("alpha"), []);
  assert.deepEqual(await found("midnight"), ["b1", "b2"]);
  assert.deepEqual(await found("old sync"), []);
  assert.equal((await found("z")).length, RUNS.length);
});

void test("no search guesses a credential an error quotes, and an error that quotes none is found", async () => {
  for (const guess of [SECRET, SECRET.slice(0, 6), "not a valid"]) {
    assert.ok(!(await listed({ search: guess })).includes("b2"), guess);
    assert.ok(!(await filtered("errorText", guess)).includes("b2"), guess);
  }
  assert.deepEqual(await filtered("errorText", "not a valid"), ["b3"]);
});

void test("the filters and the search of a request narrow the runs together", async () => {
  assert.deepEqual(
    await listed({
      filters: { status: ["failed", "is"], procedureId: ["p-2", "is"] },
      search: "url",
    }),
    ["b3"],
  );
});

void test("the runs sort by start, by duration and by the name their procedure has now, over every page", async () => {
  assert.deepEqual(await listed({}), ["b3", "b2", "b1", "a2", "a1"]);
  assert.deepEqual(
    await listed({}, { sortKey: "durationMs", sortDirection: "desc" }),
    ["b1", "a1", "b2", "a2", "b3"],
  );
  const byName = { sortKey: "procedureName", sortDirection: "asc" };
  assert.deepEqual(await listed({}, byName), ["a2", "b3", "b1", "b2", "a1"]);
  const pages = [];
  for (let offset = 0; offset < RUNS.length; offset += 2) {
    pages.push(...(await listed({}, byName, [offset, 2])));
  }
  assert.deepEqual(pages, ["a2", "b3", "b1", "b2", "a1"]);
  assert.deepEqual(await listed({}, { ...byName, sortDirection: "desc" }), [
    "a1",
    "b2",
    "b1",
    "b3",
    "a2",
  ]);
});

void test("the sort by name lists the runs stored without a procedure too", async () => {
  await holdRuns([
    run("kept", "2026-12-05T00:00:03Z", { procedureId: "p-2" }),
    run("none", "2026-12-05T00:00:02Z", {}),
    run("empty", "2026-12-05T00:00:01Z", { procedureId: "" }),
  ]);
  const byName = { sortKey: "procedureName", sortDirection: "asc" };
  assert.deepEqual(await listed({}, byName), ["empty", "none", "kept"]);
  await holdRuns(RUNS);
});

void test("pages read one after the other hold each run once while runs start in between", async () => {
  const stored = ["a", "b", "c", "d"].map((id, i) =>
    run(id, `2026-10-07T10:0${i}:00Z`, {}),
  );
  await holdRuns(stored);
  const procedures = readProceduresOnce();
  const startedBy = new Date("2026-10-07T10:30:00Z");
  const listing = await listRuns(await matchOf({ startedBy }, procedures), {}, [
    "startedAt",
  ]);
  const first = await listing.read(0, 2);
  await holdRuns([...stored, run("late", "2026-10-07T10:31:00Z", {})]);
  const second = await listing.read(2, 2);
  assert.equal(await listing.total(), 4);
  assert.deepEqual(
    [...first, ...second].map(({ _id }) => _id),
    ["d", "c", "b", "a"],
  );
});

void test("the sort and the search by name read the runs of a procedure from its index, not every run", async () => {
  await holdRuns(RUNS);
  const byName = { sortKey: "procedureName", sortDirection: "asc" };
  const sorted = await filtersOf(() => listed({}, byName, [0, 2]));
  const found = await filtersOf(() => listed({ search: "sync" }));
  const names = [...sorted, ...found].filter((f) => !f.includes("contains"));
  assert.deepEqual(
    names.filter((f) => /"op":"(ne|in)"/.test(f)),
    [],
  );
});

void test("a search finds the runs of the last of 101 deleted procedures by the name they were stored with", async () => {
  await holdRuns(
    Array.from({ length: 101 }, (_, i) =>
      run(`d${i}`, "2026-12-05T00:00:00Z", {
        procedureId: `deleted-${i}`,
        procedureName: `Import number ${i}.`,
      }),
    ),
  );
  assert.deepEqual(await listed({ search: "number 0." }), ["d0"]);
  assert.deepEqual(await listed({ search: "number 100." }), ["d100"]);
});

void test("a listing whose page fails first leaves no failed count unhandled", async (t) => {
  t.mock.method(procedureRuns, "count", async () => {
    throw new Error("count down");
  });
  t.mock.method(procedureRuns, "page", async () => {
    throw new Error("page down");
  });
  const listing = await listRuns({}, {}, ["startedAt"]);
  await assert.rejects(listing.read(0, 10), /page down/);
  await pause(0);
  await assert.rejects(listing.total(), /count down/);
});

void test("the list route reads its page while its count is still running", async (t) => {
  /** @type {PromiseWithResolvers<number>} */
  const { promise: counted, resolve: endCount } = Promise.withResolvers();
  t.mock.method(procedureRuns, "count", async () => await counted);
  const page = t.mock.method(procedureRuns, "page", async () => []);
  const answer = runRoutes.list.func.call(
    new RunsTableAPI(),
    { rawRequest: { headers: {} }, url: new URL("http://localhost/") },
    {},
    [],
    { _id: "owner", owner: true },
  );
  await pause(50);
  const pagesRead = page.mock.callCount();
  endCount(7);
  assert.equal((await answer).total, 7);
  assert.equal(pagesRead, 1);
});

/**
 * More runs than the 1,000 of an export's page, by their duration, 20 to each
 * instant: the page ends between two of the same instant. Every other one is
 * of a deleted procedure that left no name.
 */
const MANY_RUNS = Array.from({ length: 1010 }, (_, i) =>
  run(
    `r${String(i).padStart(4, "0")}`,
    new Date(Date.UTC(2026, 9, 7, 10, Math.floor(i / 20))).toISOString(),
    { procedureId: i % 2 ? "p-1" : "p-unnamed", durationMs: i },
  ),
);

const NEWEST_FIRST = MANY_RUNS.map(({ durationMs }) => durationMs).reverse();

/**
 * The duration of each run the export of the whole list writes, in its order.
 * @param {() => Promise<void>} [meanwhile] done once, after the first page
 */
async function exported(meanwhile) {
  /** @type {unknown[]} */
  const durations = [];
  void ImplementInterface(
    { getExporter, runExportJobProxy },
    {
      getExporter: async () => ({
        extension: "csv",
        contentType: "text/csv",
        createWriter: () => ({
          writeHeaders() {},
          appendRow: (_headers, { durationMs }) => durations.push(durationMs),
          close() {},
        }),
      }),
      runExportJobProxy: async ({ generate, extension, filename }) => {
        await generate({
          jobId: "job",
          tenantId: "default",
          localPath: "",
          context: undefined,
          reportProgress: async () => {
            await meanwhile?.();
            meanwhile = undefined;
          },
          signal: new AbortController().signal,
        });
        return { jobId: "job", extension, filename };
      },
    },
  );
  await runRoutes.exportStart.callback.func.call(
    new RunsTableAPI(),
    { rawRequest: { headers: {} }, url: new URL("http://localhost/") },
    {},
    undefined,
    undefined,
    [],
    { _id: "owner", owner: true },
  );
  return durations;
}

void test("an export holds every run once, the newest first, when its page ends between two runs of an instant", async () => {
  await holdRuns(MANY_RUNS);
  assert.deepEqual(await exported(), NEWEST_FIRST);
});

void test("a run stored while an export reads its pages repeats no other", async () => {
  await holdRuns(MANY_RUNS);
  const late = run("late", "2026-10-08T00:00:00Z", { durationMs: 5000 });
  const durations = await exported(async () => {
    await memory.append({ stream: "procedure_runs" }, [late]);
    await untilReadable(MANY_RUNS.length + 1);
  });
  assert.deepEqual(durations, NEWEST_FIRST);
});

void test("a run deleted while an export reads its pages hides no other", async () => {
  await holdRuns(MANY_RUNS);
  const durations = await exported(async () => {
    await memory.purge({
      stream: "procedure_runs",
      filter: [{ field: "_id", op: "eq", value: "r1009" }],
    });
  });
  assert.deepEqual(durations, NEWEST_FIRST);
});

void test("an export asks for each procedure once over its pages, one it did not find included", async (t) => {
  await holdRuns(MANY_RUNS);
  const named = t.mock.method(ProcedureModel.prototype, "named");
  await exported();
  const asked = named.mock.calls.flatMap(({ arguments: [ids] }) => ids);
  assert.deepEqual(asked, ["p-1", "p-unnamed"]);
});
