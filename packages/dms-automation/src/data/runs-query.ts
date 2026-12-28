import {
  type FieldFilter,
  FilterValuesOf,
} from "@antelopejs/interface-data-api/metadata";
import type { EventPath } from "@antelopejs/interface-event-store";
import {
  type ProcedureNow,
  proceduresNow,
} from "../db/models/procedures_now.model";
import {
  type ListedField,
  ofProcedures,
  procedureRuns,
  type RunCondition,
  type RunRow,
  type RunsMatch,
} from "../db/models/procedure_run.model";
import { runPagesByDate } from "../db/models/run_pages.model";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { MS_PER_DAY } from "../types/constants";
import { isString } from "../types/guards";
import { secretsInErrors } from "./error-secrets";

/** Reads the procedures of every run, once however often it is called. */
export type ReadProcedures = () => Promise<Map<string, ProcedureNow>>;

export function readProceduresOnce(): ReadProcedures {
  let read: Promise<Map<string, ProcedureNow>> | undefined;
  return async () => await (read ??= proceduresNow());
}

export interface RunsFilters {
  /** The column filters, by field; a run passes all of them. */
  filters?: Record<string, FieldFilter>;
  search?: string | null;
  /** Leaves out the runs started after it: they would move the pages read next. */
  startedBy?: Date;
}

/** The order a list request asks for, the newest first by default. */
export interface RunsOrder {
  sortKey?: string;
  sortDirection?: "asc" | "desc";
}

const NO_RUN: RunCondition = { any: [] };

type RunFilter = (
  value: string,
  mode: string,
) => RunsMatch | Promise<RunsMatch>;

const only = (condition: RunCondition): RunsMatch => ({ filter: [condition] });

/** The modes every column offers, and no run for one it does not. */
function emptiness(field: ListedField, mode: string): RunsMatch {
  if (mode === "is_empty") return only({ field, op: "eq", value: null });
  if (mode === "is_not_empty") return only({ field, op: "ne", value: null });
  return only(NO_RUN);
}

const choiceFilter =
  (field: ListedField): RunFilter =>
  (value, mode) => {
    if (mode === "is") return only({ field, op: "eq", value });
    if (mode === "is_not") return only({ field, op: "ne", value });
    return emptiness(field, mode);
  };

/** The procedure filter: a blank id filters nothing. */
const procedureFilter: RunFilter = (value, mode) => {
  const field = "procedureId";
  if (mode === "is_empty" || mode === "is_not_empty") {
    return emptiness(field, mode);
  }
  const id = value.trim();
  if (id === "") return {};
  return only({ field, op: mode === "is_not" ? "ne" : "eq", value: id });
};

const NUMBER_OPERATORS = new Map([
  ["is", "eq"],
  ["is_not", "ne"],
  ["greater_than", "gt"],
  ["greater_than_or_equal_to", "gte"],
  ["less_than", "lt"],
  ["less_than_or_equal_to", "lte"],
] as const);

function isNumberMode(
  mode: string,
): mode is Parameters<(typeof NUMBER_OPERATORS)["get"]>[0] {
  return [...NUMBER_OPERATORS.keys()].some((known) => known === mode);
}

const versionFilter: RunFilter = (value, mode) => {
  const field = "procedureVersion";
  const op = isNumberMode(mode) ? NUMBER_OPERATORS.get(mode) : undefined;
  if (!op) return emptiness(field, mode);
  const version = value.trim() === "" ? Number.NaN : Number(value);
  return only(
    Number.isFinite(version) ? { field, op, value: version } : NO_RUN,
  );
};

/** A calendar day as the date picker sends it, without a time. */
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

function dateOf(text: string | undefined): Date | undefined {
  const date = new Date(text?.trim() ?? "");
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Midnight UTC of the day of `date`, or of the `later`th day after it. */
function dayStart(date: Date, later = 0): Date {
  const day = Math.floor(date.getTime() / MS_PER_DAY) + later;
  return new Date(day * MS_PER_DAY);
}

/** The runs started from the day of `first` to the day of `last`, both in. */
function startedOnDays(first?: string, last?: string): RunsMatch {
  const from = dateOf(first);
  const to = dateOf(last);
  return from && to
    ? { from: dayStart(from), to: dayStart(to, 1) }
    : only(NO_RUN);
}

/**
 * The start filter, as the DMS compares dates: on whole days in UTC, and on
 * the instant when "before" and "after" are given a time.
 */
const startFilter: RunFilter = (value, mode) => {
  const field = "startedAt";
  if (mode === "is") return startedOnDays(value, value);
  if (mode === "is_between") {
    const [first, last] = value.split(",");
    return startedOnDays(first, last);
  }
  if (mode !== "less_than" && mode !== "greater_than") {
    return emptiness(field, mode);
  }
  const date = dateOf(value);
  if (!date) return only(NO_RUN);
  if (mode === "less_than") return { to: date };
  return CALENDAR_DAY.test(value.trim())
    ? { from: dayStart(date, 1) }
    : { from: new Date(date.getTime() + 1) };
};

const START_OF_ID = /^[\da-f][\da-f-]*$/;

/** Sorts after everything an id may go on with. */
const AFTER_ANY_ID = "g";

/** The run ids that start with `text`. */
function idStartsWith(text: string): RunCondition {
  const start = text.trim().toLowerCase();
  if (start === "") return { all: [] };
  if (!START_OF_ID.test(start)) return NO_RUN;
  return {
    all: [
      { field: "_id", op: "gte", value: start },
      { field: "_id", op: "lt", value: start + AFTER_ANY_ID },
    ],
  };
}

const contains = (
  field: EventPath<ProcedureRun>,
  text: string,
): RunCondition => ({ field, op: "contains", value: text.trim() });

/**
 * The runs that pass every condition. A store nests a flat list one level per
 * condition, and MongoDB refuses more than about a hundred levels: these are
 * halved instead, so their depth grows with the logarithm of their number.
 */
function allOf(conditions: RunCondition[]): RunCondition {
  if (conditions.length <= 2) return { all: conditions };
  const half = Math.ceil(conditions.length / 2);
  return {
    all: [allOf(conditions.slice(0, half)), allOf(conditions.slice(half))],
  };
}

/**
 * The runs whose error contains `text`. An error that quotes a credential its
 * run received, or may quote one, is left out: a search could guess it
 * character by character.
 */
async function errorContains(text: string): Promise<RunCondition> {
  const field = "errorMessage";
  const { secrets, uncheckedRuns } = await secretsInErrors();
  return allOf([
    contains(field, text),
    ...secrets.map((value): RunCondition => ({
      field,
      op: "notContains",
      value,
    })),
    ...uncheckedRuns.map((value): RunCondition => ({
      field: "_id",
      op: "ne",
      value,
    })),
  ]);
}

const errorFilter: RunFilter = async (value) =>
  only(await errorContains(value));

const RUN_FILTERS = new Map<string, RunFilter>([
  ["_id", (value) => only(idStartsWith(value))],
  ["startedAt", startFilter],
  ["procedureId", procedureFilter],
  ["triggerSummary", (value) => only(contains("triggerSummary.path", value))],
  ["status", choiceFilter("status")],
  ["failedStep", (value) => only(contains("failedStep.label", value))],
  ["kind", choiceFilter("kind")],
  ["triggerType", choiceFilter("triggerType")],
  ["errorMessage", errorFilter],
  ["errorText", errorFilter],
  ["procedureVersion", versionFilter],
]);

/** The DMS table view searches from this many characters on. */
const MIN_SEARCH_LENGTH = 2;

/**
 * The runs the search finds: by their id or the start of it, the name their
 * procedure has now, the path that triggered them, the step they failed at or
 * their error.
 */
async function searched(
  text: string,
  procedures: Map<string, ProcedureNow>,
): Promise<RunCondition> {
  const wanted = text.trim().toLowerCase();
  const named = [...procedures]
    .filter(([, { name }]) => name.toLowerCase().includes(wanted))
    .map(([id]) => id);
  return {
    any: [
      idStartsWith(text),
      { field: "procedureId", op: "in", value: named },
      contains("triggerSummary.path", text),
      contains("failedStep.label", text),
      await errorContains(text),
    ],
  };
}

function bothOf(a: RunsMatch, b: RunsMatch): RunsMatch {
  const from = [a.from, b.from].filter((date) => date !== undefined);
  const to = [a.to, b.to].filter((date) => date !== undefined);
  return {
    from: from.length ? new Date(Math.max(...from.map(Number))) : undefined,
    to: to.length ? new Date(Math.min(...to.map(Number))) : undefined,
    filter: [...(a.filter ?? []), ...(b.filter ?? [])],
  };
}

/**
 * The runs a list request's filters and search keep. No column holds a boolean,
 * so a filter given one keeps no run, and every run when it excludes it.
 */
export async function matchOf(
  { filters = {}, search, startedBy }: RunsFilters,
  procedures: ReadProcedures,
): Promise<RunsMatch> {
  const matches = await Promise.all(
    Object.entries(filters).flatMap(([field, filter]) => {
      const narrow = RUN_FILTERS.get(field);
      if (!narrow) return [];
      return FilterValuesOf(filter).map(async ([value, mode]) => {
        if (isString(value)) return await narrow(value, mode);
        return mode === "is_not" ? {} : only(NO_RUN);
      });
    }),
  );
  if (search && search.length >= MIN_SEARCH_LENGTH && search.trim() !== "") {
    matches.push(only(await searched(search, await procedures())));
  }
  return matches.reduce(bothOf, startedBy ? { to: startedBy } : {});
}

/** The matching runs in the order asked for, read by position. */
interface RunsByPosition {
  total(): Promise<number>;
  read(offset: number, limit: number): Promise<RunRow[]>;
}

export interface RunsListing extends RunsByPosition {
  /** Pages of `size`, of every run by date, of the first `total` in another order. */
  pages(total: number, size: number): AsyncIterable<RunRow[]>;
}

function pagedByPosition(runs: RunsByPosition): RunsListing {
  return {
    ...runs,
    async *pages(total, size) {
      for (let done = 0; done < total; done += size) {
        yield await runs.read(done, size);
      }
    },
  };
}

/** Names in the order of their character codes, capitals first, as the database sorts the procedure list. */
function byCharacterCode(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * The runs sorted by the name their procedure has now, which no run stores:
 * the procedures are sorted, then the runs of each are read by date.
 */
async function listByName(
  match: RunsMatch,
  direction: "asc" | "desc",
  fields: readonly ListedField[],
): Promise<RunsByPosition> {
  const counts = await procedureRuns.countByProcedure(match);
  const procedures = await proceduresNow(counts.map(([id]) => id));
  const sign = direction === "desc" ? -1 : 1;
  const groups = [
    ...Map.groupBy(counts, ([id]) => procedures.get(id)?.name ?? ""),
  ]
    .sort(([a], [b]) => byCharacterCode(a, b) * sign)
    .map(([, members]) => ({
      ids: members.map(([id]) => id),
      runs: members.reduce((sum, [, runs]) => sum + runs, 0),
    }));
  return {
    total: async () => groups.reduce((sum, { runs }) => sum + runs, 0),
    async read(offset, limit) {
      const reads: Promise<RunRow[]>[] = [];
      let skip = offset;
      let left = limit;
      for (const { ids, runs } of groups) {
        if (left <= 0) break;
        if (skip >= runs) {
          skip -= runs;
          continue;
        }
        const taken = Math.min(left, runs - skip);
        const ofGroup = only(ofProcedures(ids));
        reads.push(
          procedureRuns.page(bothOf(match, ofGroup), {
            sort: { direction },
            offset: skip,
            limit: taken,
            fields,
          }),
        );
        skip = 0;
        left -= taken;
      }
      return (await Promise.all(reads)).flat();
    },
  };
}

export async function listRuns(
  match: RunsMatch,
  { sortKey, sortDirection }: RunsOrder,
  fields: readonly ListedField[],
): Promise<RunsListing> {
  const direction = sortKey ? (sortDirection ?? "asc") : "desc";
  if (sortKey === "procedureName") {
    return pagedByPosition(await listByName(match, direction, fields));
  }
  const field = sortKey === "durationMs" ? sortKey : "startedAt";
  const listing = pagedByPosition({
    total: async () => await procedureRuns.count(match),
    read: async (offset, limit) =>
      await procedureRuns.page(match, {
        sort: { field, direction },
        offset,
        limit,
        fields,
      }),
  });
  if (field === "durationMs") return listing;
  return {
    ...listing,
    pages: (_total, size) => runPagesByDate(match, direction, fields, size),
  };
}
