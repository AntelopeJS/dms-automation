import { GetEventStream } from "@antelopejs/interface-event-store";
import type { FailureStreak } from "../../stats/health";
import { ProcedureRun } from "../tables/procedure_run.table";
import {
  procedureRuns,
  PROCEDURES_PER_QUERY,
  production,
  type RunCondition,
  STATS_FIELDS,
  type StatsQuery,
  type StatsRun,
} from "./procedure_run.model";
import { withRedactedErrors } from "./redacted_errors";

/**
 * Runs per procedure from which reading the newest run of each procedure in
 * the index costs less than grouping every run by procedure.
 */
const GROUPED_RUNS_PER_PROCEDURE = 200;

function stream() {
  return GetEventStream(ProcedureRun);
}

/** The runs of a procedure started at a date, or after it. */
function startedOf(
  procedureId: string,
  op: "eq" | "gt",
  date: Date,
): RunCondition[] {
  return [
    { field: "procedureId", op: "eq", value: procedureId },
    { field: "startedAt", op, value: date },
  ];
}

/** What `read` gives for the runs that meet one of these conditions, one per procedure. */
async function readAnyOf<Row>(
  conditions: readonly RunCondition[],
  read: (any: readonly RunCondition[]) => Promise<Row[]>,
): Promise<Row[]> {
  const reads: Promise<Row[]>[] = [];
  for (let i = 0; i < conditions.length; i += PROCEDURES_PER_QUERY) {
    reads.push(read(conditions.slice(i, i + PROCEDURES_PER_QUERY)));
  }
  return (await Promise.all(reads)).flat();
}

/**
 * Whether few runs are stored for that many procedures, of the query's status
 * when it has one. Its dates are left out: with them, no index answers alone.
 */
async function isWorthGrouping(
  { status }: StatsQuery,
  procedures: number,
): Promise<boolean> {
  const limit = procedures * GROUPED_RUNS_PER_PROCEDURE;
  const runs = await stream().count({
    filter: status ? [{ field: "status", op: "eq", value: status }] : [],
    limit,
  });
  return runs < limit;
}

/**
 * The runs of the last instant each procedure ran at, those of one procedure
 * oldest first.
 */
async function lastByGroup(
  query: StatsQuery,
  procedureIds: readonly string[],
): Promise<StatsRun[]> {
  const groups = await stream().aggregate({
    ...production(query),
    groupBy: { procedureId: "procedureId" },
    measures: { last: { max: "startedAt" } },
  });
  const wanted = new Set(procedureIds);
  const lasts = groups.flatMap(({ procedureId, last }): RunCondition[] =>
    procedureId && last && wanted.has(procedureId)
      ? [{ all: startedOf(procedureId, "eq", last) }]
      : [],
  );
  return await readAnyOf(lasts, async (any) => {
    const runs: StatsRun[] = [];
    for await (const page of stream().export({
      ...production(query, any),
      fields: STATS_FIELDS,
    })) {
      runs.push(...page);
    }
    return runs;
  });
}

/**
 * The newest production run the query selects of each procedure given, by the
 * procedure's id. Its cost follows the number of procedures when they ran a
 * lot, and the number of runs when they did not.
 */
export async function newestOfEach(
  query: StatsQuery,
  procedureIds: readonly string[],
): Promise<Map<string, StatsRun>> {
  const isGrouped =
    procedureIds.length > 1 &&
    (await isWorthGrouping(query, procedureIds.length));
  const runs = isGrouped
    ? await withRedactedErrors(await lastByGroup(query, procedureIds))
    : [
        ...(
          await procedureRuns.newestPerProcedure(query, procedureIds, 1)
        ).values(),
      ].flat();
  return new Map(runs.map((run) => [run.procedureId, run]));
}

/**
 * How many production runs of each procedure failed after its run in
 * `lastOther`, or since `from` when it has none there, and when the first of
 * them started. Those that tie with that run are counted apart: one query for
 * both can take MongoDB ten times as long.
 */
export async function failuresAfter(
  from: Date,
  procedureIds: readonly string[],
  lastOther: ReadonlyMap<string, StatsRun>,
): Promise<Map<string, FailureStreak>> {
  const tied: RunCondition[] = [];
  const later: RunCondition[] = [];
  for (const id of procedureIds) {
    const other = lastOther.get(id);
    if (!other) {
      later.push({ field: "procedureId", op: "eq", value: id });
      continue;
    }
    const { _id, startedAt } = other;
    const isAhead: RunCondition = { field: "_id", op: "gt", value: _id };
    tied.push({ all: [...startedOf(id, "eq", startedAt), isAhead] });
    later.push({ all: startedOf(id, "gt", startedAt) });
  }
  const count = (any: readonly RunCondition[]) =>
    stream().aggregate({
      ...production({ from, status: "failed" }, any),
      groupBy: { procedureId: "procedureId" },
      measures: { length: "count", since: { min: "startedAt" } },
    });
  const [atOnce, afterwards] = await Promise.all([
    readAnyOf(tied, count),
    readAnyOf(later, count),
  ]);
  const streaks = new Map<string, FailureStreak>();
  for (const { procedureId, length, since } of [...atOnce, ...afterwards]) {
    const id = String(procedureId);
    const first = streaks.get(id);
    streaks.set(id, {
      length: length + (first?.length ?? 0),
      since: first?.since ?? since ?? undefined,
    });
  }
  return streaks;
}
