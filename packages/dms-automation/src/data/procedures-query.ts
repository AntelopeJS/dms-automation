import type { ProcedureSummaryRow } from "../db/models/stats.model";
import { API_MESSAGES, refused } from "../routes/requests";
import { stateRank } from "../stats/health";
import { isNumber, isObjectOrNull, isString } from "../types/guards";
import { batchEntries } from "./count-batch";

/**
 * A query-string value as text: the API hands a parameter sent without a
 * value (`?search`, an emptied search field) in as `true`.
 */
function queryText(raw: QueryValue): string {
  return isString(raw) ? raw.trim() : "";
}

/** Text as the search compares it: lower case, accents dropped. */
function folded(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

interface ColumnFilter {
  mode: string;
  values: string[];
}

/** The modes that read whether a row holds a value, and none of their own. */
const EMPTINESS_MODES = new Set(["is_empty", "is_not_empty"]);

function parseFilter(raw: QueryValue): ColumnFilter | undefined {
  const text = queryText(raw);
  if (!text) return undefined;
  const idx = text.indexOf(":");
  const [mode, value] =
    idx < 0 ? ["is", text] : [text.slice(0, idx), text.slice(idx + 1)];
  const values = value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  return values.length || EMPTINESS_MODES.has(mode)
    ? { mode, values }
    : undefined;
}

const parseFilters = (raw: FilterValues): ColumnFilter[] =>
  [raw].flat().flatMap((value) => parseFilter(value) ?? []);

const NEGATED_MODES = new Set(["is_not", "exclude"]);

/**
 * Whether a row holding these values passes every filter of a column: a tab
 * and the column's own filter are sent as two.
 */
function passes(
  values: readonly string[],
  filters: readonly ColumnFilter[],
): boolean {
  return filters.every((filter) => passesOne(values, filter));
}

function passesOne(values: readonly string[], filter: ColumnFilter): boolean {
  if (EMPTINESS_MODES.has(filter.mode)) {
    return (values.length === 0) === (filter.mode === "is_empty");
  }
  const hit = values.some((v) => filter.values.includes(v));
  return NEGATED_MODES.has(filter.mode) ? !hit : hit;
}

/**
 * What the search reads in a row: its name and description, the paths and
 * schedules of its triggers, and its last error.
 */
function searchedText(row: ProcedureSummaryRow): string {
  return folded(
    [
      row.name,
      row.description,
      row.lastError ?? "",
      ...row.triggers.flatMap((t) => [t.path ?? "", t.cron ?? ""]),
    ].join("\n"),
  );
}

/** The table's query: its search and its column filters, raw. */
export interface ProceduresQuery {
  search?: QueryValue;
  filter_status?: FilterValues;
  filter_triggerTypes?: FilterValues;
}

/** The query of the Procedures list beside its filters: search, sort and page. */
export interface ProceduresListQuery extends Pick<ProceduresQuery, "search"> {
  offset?: QueryValue;
  limit?: QueryValue;
  sortKey?: QueryValue;
  sortDirection?: QueryValue;
}

/** The rows the search and the status and trigger filters keep. */
export function applyQuery(
  rows: ProcedureSummaryRow[],
  query: ProceduresQuery,
): ProcedureSummaryRow[] {
  const q = folded(queryText(query.search));
  const status = parseFilters(query.filter_status);
  const triggerTypes = parseFilters(query.filter_triggerTypes);
  return rows.filter(
    (r) =>
      (!q || searchedText(r).includes(q)) &&
      passes([r.status], status) &&
      passes(r.triggerTypes, triggerTypes),
  );
}

const SORTABLE_KEYS = [
  "name",
  "trigger",
  "status",
  "lastRunAt",
  "successRate",
  "avgDurationMs",
  "runs",
] as const satisfies readonly (keyof ProcedureSummaryRow)[];

function isSortableKey(key: string): key is (typeof SORTABLE_KEYS)[number] {
  return SORTABLE_KEYS.some((sortable) => sortable === key);
}

/**
 * A query-string value as the API hands it in: text, or `true` for a
 * parameter sent without a value.
 */
export type QueryValue = string | true | undefined;

/** The filters of one column: a parameter may be sent several times. */
type FilterValues = QueryValue | string[];

type SortValue = ProcedureSummaryRow[keyof ProcedureSummaryRow];

/** Text a row's value sorts by: its JSON for an object (a trigger summary). */
function sortText(value: SortValue): string {
  return isObjectOrNull(value) ? JSON.stringify(value) : String(value);
}

function compareValues(a: SortValue, b: SortValue, dir: number): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (isNumber(a) && isNumber(b)) return (a - b) * dir;
  return sortText(a).localeCompare(sortText(b)) * dir;
}

/**
 * By state, the ones that need attention first (last with `dir` -1), then by
 * name.
 */
function byState(
  a: ProcedureSummaryRow,
  b: ProcedureSummaryRow,
  dir = 1,
): number {
  return (
    (stateRank(a.status) - stateRank(b.status)) * dir ||
    a.name.localeCompare(b.name)
  );
}

export function sortRows(
  rows: ProcedureSummaryRow[],
  sortKey?: QueryValue,
  sortDirection?: QueryValue,
): ProcedureSummaryRow[] {
  const k = queryText(sortKey);
  if (!isSortableKey(k)) return [...rows].sort((a, b) => byState(a, b));
  const dir = sortDirection === "desc" ? -1 : 1;
  if (k === "status") return [...rows].sort((a, b) => byState(a, b, dir));
  return [...rows].sort((a, b) => compareValues(a[k], b[k], dir));
}

/**
 * Parse a query-string integer, falling back when it is missing or not a finite
 * number (so a malformed `?limit=abc` doesn't slice to an empty page).
 */
export function toInt(raw: QueryValue, fallback: number, min: number): number {
  const n = Math.trunc(Number(raw));
  return Number.isFinite(n) && n >= min ? n : fallback;
}

/** The fields of a row that the summary serves alone. */
const SUMMARY_FIELDS = [
  "procedureId",
  "name",
  "description",
  "status",
] as const satisfies readonly (keyof ProcedureSummaryRow)[];

/**
 * The fields `?fields=name,status` names, always with the id. A name that is
 * not in the list above, or no name at all, is a 400.
 */
export function summaryFields(raw: string | true) {
  const names = new Set(String(raw).split(","));
  const fields = SUMMARY_FIELDS.filter(
    (field) => names.delete(field) || field === "procedureId",
  );
  if (names.size > 0) {
    throw refused(
      400,
      `fields must be a comma-separated list of ${SUMMARY_FIELDS.join(", ")}`,
      `${API_MESSAGES}.invalidBody`,
    );
  }
  return fields;
}

function countQuery(params: URLSearchParams): ProceduresQuery {
  return {
    search: params.get("search") ?? undefined,
    filter_status: params.getAll("filter_status"),
    filter_triggerTypes: params.getAll("filter_triggerTypes"),
  };
}

/** The tab counters of `GET count/batch`, see {@link batchEntries}. */
export function countQueries(
  rows: ProcedureSummaryRow[],
  entries: readonly string[],
): Record<string, number> {
  return Object.fromEntries(
    batchEntries(entries).map(({ id, params }) => [
      id,
      applyQuery(rows, countQuery(params)).length,
    ]),
  );
}

/** A procedure as the runs table's relation picker lists it. */
export interface ProcedureOption {
  procedureId: string;
  _id: string;
  name: string;
}

/**
 * The picker's options, sorted by name: those of the `ids` asked for when
 * there are (`?ids=`: how a picked procedure's chip and field name it), else
 * those the search matches.
 */
export function procedureOptions(
  procedures: Array<{ _id: string; name: string }>,
  search: QueryValue,
  ids: string[] = [],
): ProcedureOption[] {
  const q = folded(queryText(search));
  const asked = new Set(ids);
  return procedures
    .map((p) => ({ procedureId: p._id, _id: p._id, name: p.name }))
    .filter((p) => asked.size === 0 || asked.has(p.procedureId))
    .filter((p) => !q || folded(p.name).includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
}
