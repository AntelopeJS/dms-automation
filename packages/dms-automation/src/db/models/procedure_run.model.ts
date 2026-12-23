import {
  type EventCondition,
  type EventMatch,
  type EventPageQuery,
  type EventPath,
  GetEventStream,
} from "@antelopejs/interface-event-store";
import type { ProcedureRunStatus } from "@antelopejs/interface-dms-automation";
import { escapeRegex, storedSecretsOf } from "../../runtime/boundRunLog";
import type { DurationCount } from "../../stats/kpi";
import { ProcedureRun } from "../tables/procedure_run.table";

/** What the run list reads of a run: its columns, sorts and filters. */
export const LISTED_FIELDS = [
  "startedAt",
  "endedAt",
  "procedureId",
  "procedureName",
  "triggerSummary",
  "triggerType",
  "triggerPayload",
  "status",
  "errorMessage",
  "failedStep",
  "durationMs",
  "kind",
  "rerunOf",
  "procedureVersion",
] as const;

export type ListedField = (typeof LISTED_FIELDS)[number];

export type RunCondition = EventCondition<EventPath<ProcedureRun>>;

/** Which stored runs a read is about, every one by default. */
export type RunsMatch = EventMatch<ProcedureRun>;

export type RunRow = Pick<ProcedureRun, "_id"> &
  Partial<Pick<ProcedureRun, ListedField>>;

export type StatsRun = Pick<
  ProcedureRun,
  | "_id"
  | "procedureId"
  | "procedureName"
  | "startedAt"
  | "endedAt"
  | "status"
  | "errorMessage"
  | "kind"
  | "failedNodeId"
  | "triggerNodeId"
>;

const STATS_FIELDS = [
  "_id",
  "procedureId",
  "procedureName",
  "startedAt",
  "endedAt",
  "status",
  "errorMessage",
  "kind",
  "failedNodeId",
  "triggerNodeId",
] as const;

/** The production runs a stats figure is read from. */
export interface StatsQuery {
  /** Started at or after. */
  from: Date;
  /** Started at or before. */
  to?: Date;
  /** Started at one of these instants. */
  at?: readonly Date[];
  procedureId?: string;
  /** Of these procedures, each started strictly after its date. */
  after?: ReadonlyMap<string, Date>;
  status?: ProcedureRunStatus;
  /** Of any status but this one. */
  exceptStatus?: ProcedureRunStatus;
}

/** How many runs of a procedure were found, and when they started. */
export interface RunSpan {
  runs: number;
  first: Date;
  last: Date;
}

/**
 * List-view shape of a run: everything except the trigger payload and the
 * execution log, which can be large. The full run is read by id.
 */
export type RunSummary = Pick<
  ProcedureRun,
  | "_id"
  | "procedureId"
  | "procedureName"
  | "startedAt"
  | "endedAt"
  | "status"
  | "errorMessage"
  | "triggerNodeId"
  | "kind"
  | "failedNodeId"
  | "rerunOf"
>;

const RUN_SUMMARY_FIELDS = [
  "_id",
  "procedureId",
  "procedureName",
  "startedAt",
  "endedAt",
  "status",
  "errorMessage",
  "triggerNodeId",
  "kind",
  "failedNodeId",
  "rerunOf",
] as const;

/**
 * A query on the runs of a procedure a run is compared with: its tests, or
 * its production runs (`run` or `rerun`), in a time range, of one status when
 * given.
 */
export interface HistoryQuery {
  tests: boolean;
  /** Started strictly after. */
  after?: Date;
  /** Started strictly before. */
  before?: Date;
  status?: ProcedureRunStatus;
}

/** When a run started and ended, and how long it took. */
export type RunTiming = Pick<
  ProcedureRun,
  "_id" | "procedureId" | "startedAt" | "endedAt" | "status" | "durationMs"
>;

const RUN_TIMING_FIELDS = [
  "_id",
  "procedureId",
  "startedAt",
  "endedAt",
  "status",
  "durationMs",
] as const;

/** Rows a read of whole runs, with their logs, holds in memory at once. */
const WHOLE_RUNS_PER_PAGE = 100;

/** Failed runs, with their payloads, a look for credentials holds at once. */
const FAILED_RUNS_PER_PAGE = 500;

/** Runs one purge names by their id. */
const RUNS_PER_PURGE = 500;

/** The first instant after `date`, as a date has no part of a millisecond. */
function justAfter(date: Date): Date {
  return new Date(date.getTime() + 1);
}

/** The production runs a stats query selects, test runs left out. */
function production({
  procedureId,
  status,
  exceptStatus,
  from,
  to,
  at,
  after,
}: StatsQuery): EventMatch<ProcedureRun> {
  const filter: EventCondition<keyof ProcedureRun>[] = [
    { field: "kind", op: "ne", value: "test" },
  ];
  if (procedureId) {
    filter.push({ field: "procedureId", op: "eq", value: procedureId });
  }
  if (status) filter.push({ field: "status", op: "eq", value: status });
  if (exceptStatus) {
    filter.push({ field: "status", op: "ne", value: exceptStatus });
  }
  if (at) filter.push({ field: "startedAt", op: "in", value: at });
  if (after) {
    filter.push({
      any: [...after].map(([id, date]) => ({
        all: [
          { field: "procedureId", op: "eq", value: id },
          { field: "startedAt", op: "gt", value: date },
        ],
      })),
    });
  }
  return { from, to: to && justAfter(to), filter };
}

function history(
  procedureId: string,
  { tests, after, before, status }: HistoryQuery,
): EventMatch<ProcedureRun> {
  const filter: EventCondition<keyof ProcedureRun>[] = [
    { field: "procedureId", op: "eq", value: procedureId },
    { field: "kind", op: tests ? "eq" : "ne", value: "test" },
  ];
  if (status) filter.push({ field: "status", op: "eq", value: status });
  return { from: after && justAfter(after), to: before, filter };
}

function stream() {
  return GetEventStream(ProcedureRun);
}

/** The stored runs, read and written through the project's event store. */
export class ProcedureRunModel {
  /**
   * Store a finished run. Sent again after a failure, the same run is stored
   * once: it keeps its `_id` and its date.
   *
   * It is readable within a few seconds, not at once. What needs a run that
   * just ended takes it from `executeProcedure`.
   */
  async insert(run: ProcedureRun): Promise<void> {
    await stream().append([run]);
  }

  async get(id: string): Promise<ProcedureRun | undefined> {
    const { events } = await stream().read({
      filter: [{ field: "_id", op: "eq", value: id }],
      limit: 1,
    });
    return events[0];
  }

  /** Whether reads return the run yet. */
  async isReadable({
    _id,
    startedAt,
  }: Pick<ProcedureRun, "_id" | "startedAt">): Promise<boolean> {
    const found = await stream().count({
      from: startedAt,
      to: justAfter(startedAt),
      filter: [{ field: "_id", op: "eq", value: _id }],
      limit: 1,
    });
    return found > 0;
  }

  /**
   * The newest production runs the query selects, newest first, at most
   * `count` when given.
   */
  async newestForStats(query: StatsQuery, count?: number): Promise<StatsRun[]> {
    const match = { ...production(query), fields: STATS_FIELDS };
    if (count !== undefined) {
      return (await stream().read({ ...match, limit: count })).events;
    }
    const runs: StatsRun[] = [];
    for await (const page of stream().export({ ...match, direction: "desc" })) {
      runs.push(...page);
    }
    return runs;
  }

  /**
   * The newest production runs the query selects of each procedure given,
   * newest first, at most `count` of each, by the procedure's id.
   */
  async newestPerProcedure(
    query: StatsQuery,
    procedureIds: readonly string[],
    count: number,
  ): Promise<Map<string | null, StatsRun[]>> {
    const newest = await stream().readNewestOfEach({
      ...production(query),
      field: "procedureId",
      values: procedureIds,
      limit: count,
      fields: STATS_FIELDS,
    });
    return new Map(newest.map(({ value, events }) => [value, events]));
  }

  /** How many production runs the query selects. */
  async countForStats(query: StatsQuery): Promise<number> {
    return await stream().count(production(query));
  }

  /** How many production runs the query selects, per status. */
  async countPerStatus(query: StatsQuery): Promise<Map<string, number>> {
    const groups = await stream().aggregate({
      ...production(query),
      groupBy: { status: "status" },
      measures: { runs: "count" },
    });
    return new Map(groups.map((g) => [String(g.status), g.runs]));
  }

  /**
   * How many production runs the query selects, and their mean duration,
   * per procedure.
   */
  async countPerProcedure(
    query: StatsQuery,
  ): Promise<Map<string, { runs: number; avgDurationMs: number | null }>> {
    const groups = await stream().aggregate({
      ...production(query),
      groupBy: { procedureId: "procedureId" },
      measures: { runs: "count", avgDurationMs: { avg: "durationMs" } },
    });
    return new Map(
      groups.map(({ procedureId, runs, avgDurationMs }) => [
        String(procedureId),
        { runs, avgDurationMs },
      ]),
    );
  }

  /**
   * How many production runs the query selects, and when the first and the
   * last of them started, per procedure.
   */
  async spanPerProcedure(query: StatsQuery): Promise<Map<string, RunSpan>> {
    const groups = await stream().aggregate({
      ...production(query),
      groupBy: { procedureId: "procedureId" },
      measures: {
        runs: "count",
        first: { min: "startedAt" },
        last: { max: "startedAt" },
      },
    });
    return new Map(
      groups.flatMap(({ procedureId, runs, first, last }) =>
        procedureId && first && last
          ? [[procedureId, { runs, first, last }] as const]
          : [],
      ),
    );
  }

  /**
   * How many production runs the query selects ended each way in each bucket of
   * `stepMs` starting at `first`, keyed by the bucket's index.
   */
  async countPerBucket(
    query: StatsQuery,
    first: Date,
    stepMs: number,
  ): Promise<Map<number, DurationCount[]>> {
    const groups = await stream().aggregate({
      ...production(query),
      groupBy: { start: { every: stepMs, origin: first }, status: "status" },
      measures: { runs: "count" },
    });
    return Map.groupBy(
      groups.map((group) => ({ ...group, durationMs: null })),
      ({ start }) => bucketOf(start, first, stepMs),
    );
  }

  /**
   * How many production runs the query selects took each duration, for a
   * percentile: one row per distinct duration, however many runs share it.
   */
  async countPerDuration(query: StatsQuery): Promise<DurationCount[]> {
    return await stream().aggregate({
      ...production(query),
      groupBy: { status: "status", durationMs: "durationMs" },
      measures: { runs: "count" },
    });
  }

  /** {@link countPerDuration} in each bucket, keyed by the bucket's index. */
  async countPerBucketAndDuration(
    query: StatsQuery,
    first: Date,
    stepMs: number,
  ): Promise<Map<number, DurationCount[]>> {
    const groups = await stream().aggregate({
      ...production(query),
      groupBy: {
        start: { every: stepMs, origin: first },
        status: "status",
        durationMs: "durationMs",
      },
      measures: { runs: "count" },
    });
    return Map.groupBy(groups, ({ start }) => bucketOf(start, first, stepMs));
  }

  /**
   * The run whose steps saw `contextRunId` as their `ExecutionCtx.runId`, when
   * it is still stored.
   */
  async findByContextRunId(
    contextRunId: string,
  ): Promise<Pick<ProcedureRun, "_id"> | undefined> {
    const { events } = await stream().read({
      filter: [{ field: "contextRunId", op: "eq", value: contextRunId }],
      limit: 1,
      fields: ["_id"],
    });
    return events[0];
  }

  /**
   * The last name and the highest version the runs of these procedures were
   * stored with, or the runs of every procedure but these. A run without a
   * name gives none.
   */
  async lastStored(
    procedures: { of: readonly string[] } | { except: readonly string[] },
  ): Promise<Map<string, { name: string; version?: number }>> {
    const field = "procedureId";
    if ("of" in procedures && procedures.of.length === 0) return new Map();
    const groups = await stream().aggregate({
      filter:
        "of" in procedures
          ? [{ field, op: "in", value: procedures.of }]
          : procedures.except.map((value) => ({ field, op: "ne", value })),
      groupBy: { procedureId: "procedureId", procedureName: "procedureName" },
      measures: {
        newest: { max: "startedAt" },
        version: { max: "procedureVersion" },
      },
    });
    const byAge = groups.sort(
      (a, b) => (a.newest?.getTime() ?? 0) - (b.newest?.getTime() ?? 0),
    );
    const last = new Map<string, { name: string; version?: number }>();
    for (const { procedureId, procedureName, version } of byAge) {
      if (!procedureId || !procedureName) continue;
      const highest = Math.max(
        last.get(procedureId)?.version ?? 0,
        version ?? 0,
      );
      last.set(procedureId, {
        name: procedureName,
        version: highest || undefined,
      });
    }
    return last;
  }

  /**
   * The newest run of a procedure the query matches: the previous run a trace
   * compares with, however far back.
   */
  async newest(
    procedureId: string,
    query: HistoryQuery,
  ): Promise<RunSummary | undefined> {
    const { events } = await stream().read({
      ...history(procedureId, query),
      limit: 1,
      fields: RUN_SUMMARY_FIELDS,
    });
    return events[0];
  }

  /** The last successful run of a procedure the query matches, with its log. */
  async lastSuccess(
    procedureId: string,
    query: HistoryQuery,
  ): Promise<ProcedureRun | undefined> {
    const { events } = await stream().read({
      ...history(procedureId, { ...query, status: "ok" }),
      limit: 1,
    });
    return events[0];
  }

  /** The oldest run of a procedure the query matches: the next run. */
  async oldest(
    procedureId: string,
    query: HistoryQuery,
  ): Promise<RunSummary | undefined> {
    const { events } = await stream().read({
      ...history(procedureId, query),
      sort: { direction: "asc" },
      limit: 1,
      fields: RUN_SUMMARY_FIELDS,
    });
    return events[0];
  }

  async page(
    match: RunsMatch,
    page: Pick<
      EventPageQuery<ProcedureRun, ListedField>,
      "sort" | "offset" | "limit" | "fields"
    >,
  ): Promise<RunRow[]> {
    return (await stream().read({ ...match, ...page })).events;
  }

  async count(match: RunsMatch): Promise<number> {
    return await stream().count(match);
  }

  async countByProcedure(match: RunsMatch): Promise<[string, number][]> {
    const groups = await stream().aggregate({
      ...match,
      groupBy: { procedureId: "procedureId" },
      measures: { runs: "count" },
    });
    return groups.map((g) => [g.procedureId ?? "", g.runs]);
  }

  /**
   * The credentials the stored errors quote in clear, each once: a run stored
   * before the project marked a name as sensitive kept its value.
   */
  async secretsInErrors(): Promise<string[]> {
    const quoted = new Set<string>();
    for await (const page of stream().export({
      filter: [{ field: "errorMessage", op: "ne", value: null }],
      fields: ["errorMessage", "triggerPayload"],
      pageSize: FAILED_RUNS_PER_PAGE,
    })) {
      for (const { errorMessage, triggerPayload } of page) {
        const error = errorMessage?.toLowerCase() ?? "";
        for (const secret of storedSecretsOf(triggerPayload)) {
          if (error.includes(secret.toLowerCase())) quoted.add(secret);
        }
      }
    }
    return [...quoted];
  }

  /** How many runs of a procedure the query matches. */
  async countHistory(
    procedureId: string,
    query: HistoryQuery,
  ): Promise<number> {
    return await stream().count(history(procedureId, query));
  }

  /**
   * The timings of the successful runs of a procedure the query matches,
   * newest first, at most `limit`.
   */
  async successTimings(
    procedureId: string,
    query: HistoryQuery,
    limit: number,
  ): Promise<RunTiming[]> {
    const { events } = await stream().read({
      ...history(procedureId, { ...query, status: "ok" }),
      limit,
      fields: RUN_TIMING_FIELDS,
    });
    return events;
  }

  /** Whether any run started before `date`. */
  async hasRunBefore(date: Date): Promise<boolean> {
    return (await stream().count({ to: date, limit: 1 })) > 0;
  }

  /**
   * Delete the runs started at `from` or after, every run when left out, whose
   * trigger payload, error message or a log entry message or structured value
   * names one of `identifiers` (a deleted member's id and email), matched
   * case-insensitively; returns how many went.
   */
  async eraseMentioning(
    identifiers: readonly string[],
    from?: Date,
  ): Promise<number> {
    const isMentioned = mentionOf(identifiers);
    if (!isMentioned) return 0;
    const ids: string[] = [];
    for await (const page of stream().export({
      from,
      fields: ["triggerPayload", "errorMessage", "logs"],
      pageSize: WHOLE_RUNS_PER_PAGE,
    })) {
      ids.push(...page.filter(isMentioned).map((run) => run._id));
    }
    for (let i = 0; i < ids.length; i += RUNS_PER_PURGE) {
      const value = ids.slice(i, i + RUNS_PER_PURGE);
      await stream().purge({ filter: [{ field: "_id", op: "in", value }] });
    }
    return ids.length;
  }

  /**
   * Over-fetch one extra row as a "has next page" probe. The caller trims
   * the surplus row and uses its presence to decide whether a next page
   * exists.
   */
  async listByProcedure(
    procedureId: string,
    page: number,
    limit: number,
    peek = false,
  ): Promise<RunSummary[]> {
    const { events } = await stream().read({
      filter: [{ field: "procedureId", op: "eq", value: procedureId }],
      offset: page * limit,
      limit: peek ? limit + 1 : limit,
      fields: RUN_SUMMARY_FIELDS,
    });
    return events;
  }
}

export const procedureRuns = new ProcedureRunModel();

function bucketOf(start: Date, first: Date, stepMs: number): number {
  return Math.round((start.getTime() - first.getTime()) / stepMs);
}

/** The parts of a run that may name a person. */
type MentioningRun = Pick<
  ProcedureRun,
  "triggerPayload" | "errorMessage" | "logs"
>;

/**
 * Whether a run names one of `identifiers`, without case; `undefined` when
 * there is nobody to look for.
 */
export function mentionOf(
  identifiers: readonly string[],
): ((run: MentioningRun) => boolean) | undefined {
  const wanted = identifiers.filter((id) => id.trim() !== "");
  if (wanted.length === 0) return undefined;
  const pattern = new RegExp(wanted.map(escapeRegex).join("|"), "i");
  return ({ triggerPayload, errorMessage, logs }) =>
    pattern.test(triggerPayload ?? "") ||
    pattern.test(errorMessage ?? "") ||
    (logs?.entries ?? []).some(
      ({ message, value }) =>
        pattern.test(message ?? "") ||
        (value !== undefined && pattern.test(JSON.stringify(value))),
    );
}
