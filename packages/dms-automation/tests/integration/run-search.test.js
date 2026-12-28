const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const { matchOf, readProceduresOnce } = require("../../dist/data/runs-query");
const { procedureRuns } = require("../../dist/db/models/procedure_run.model");

/** More conditions than the levels MongoDB nests. */
const CREDENTIALS = 250;

/**
 * A run that failed with `errorMessage`, stored with these query parameters.
 * @param {string} errorMessage
 * @param {Record<string, string>} query
 */
const failedRun = (errorMessage, query) => ({
  _id: randomUUID(),
  procedureId: "run-search",
  procedureName: "Run search",
  startedAt: new Date(),
  endedAt: new Date(),
  status: "failed",
  kind: "run",
  errorMessage,
  triggerNodeId: "t",
  triggerPayload: JSON.stringify({ query }),
  logs: { fires: [], entries: [] },
  stepNames: {},
});

it("searches the errors of runs that quote hundreds of credentials, leaving those runs out", async () => {
  const secrets = Array.from(
    { length: CREDENTIALS },
    (_, i) => `clear-credential-${i}-end`,
  );
  const quoting = failedRun(
    `refused ${secrets.join(" ")}`,
    Object.fromEntries(secrets.map((secret, i) => [`token${i}`, secret])),
  );
  const plain = failedRun("refused after 30 s", {});
  await procedureRuns.insert(quoting);
  await procedureRuns.insert(plain);
  const deadline = Date.now() + 20_000;
  while (
    !(await procedureRuns.isReadable(plain)) ||
    !(await procedureRuns.isReadable(quoting))
  ) {
    assert.ok(Date.now() < deadline, "the runs are readable in time");
    await sleep(100);
  }

  for (const filters of [
    { search: "refused" },
    { filters: { errorMessage: ["refused", "contains"] } },
  ]) {
    const match = await matchOf(filters, readProceduresOnce());
    const found = await procedureRuns.page(match, {
      sort: { direction: "desc" },
      offset: 0,
      limit: 10,
      fields: ["procedureId"],
    });
    assert.deepEqual(
      found.map(({ _id }) => _id),
      [plain._id],
    );
  }
});
