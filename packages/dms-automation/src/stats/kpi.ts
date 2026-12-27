import { MS_PER_DAY, MS_PER_HOUR } from "../types/constants";
import { deltaPercent, type RunCounts } from "./health";

/** The figures a KPI card can show. */
const KPI_METRICS = ["runs", "success-rate", "failed", "duration-p95"] as const;

export type KpiMetric = (typeof KPI_METRICS)[number];

export function isKpiMetric(value: string): value is KpiMetric {
  return KPI_METRICS.some((metric) => metric === value);
}

/**
 * What a `KpiCard` reads from its `fetchUrl`. A figure with nothing to
 * compute it from (a rate over no run) is left out: the card then shows "—",
 * where `null` would read as 0.
 */
export interface KpiPayload {
  value?: number;
  previousValue?: number;
  delta?: number | null;
  sparkline: number[];
}

/** A time window and the one it is compared with. */
export interface KpiWindow {
  from: Date;
  to: Date;
  compareFrom?: Date;
  compareTo?: Date;
  /** The reader's IANA time zone, whose days a long window is cut in. */
  timeZone?: string;
}

const PERCENT = 100;
const ONE_DECIMAL = 10;

/**
 * Fewer runs than this in the compared window and the change says nothing:
 * 1 run against 40 reads "+3,900%", a single failed run swings the rate.
 */
export const MIN_COMPARED_RUNS = 10;

function roundOne(value: number): number {
  return Math.round(value * ONE_DECIMAL) / ONE_DECIMAL;
}

/** What a KPI reads of a set of runs. */
export interface Tally extends RunCounts {
  p95DurationMs: number | null;
}

/** The tally of a window, and of each of its buckets, oldest first. */
export interface WindowTally {
  total: Tally;
  buckets: Tally[];
}

const METRIC_VALUE: Record<KpiMetric, (t: Tally) => number | null> = {
  runs: (t) => t.total,
  failed: (t) => t.failed,
  "success-rate": (t) =>
    t.ok + t.failed > 0 ? roundOne((t.ok / (t.ok + t.failed)) * PERCENT) : null,
  "duration-p95": (t) => t.p95DurationMs,
};

const P95 = 0.95;

/** How many runs of one status took one duration, `null` for an unknown one. */
export interface DurationCount {
  status: string | null;
  durationMs: number | null;
  runs: number;
}

export function tallyOf(counts: readonly DurationCount[]): Tally {
  const runsOf = (status?: string): number =>
    counts.reduce(
      (sum, c) => (status && c.status !== status ? sum : sum + c.runs),
      0,
    );
  return {
    total: runsOf(),
    ok: runsOf("ok"),
    failed: runsOf("failed"),
    p95DurationMs: countedPercentile(counts, P95),
  };
}

/** p-th percentile (0–1) of the durations of the counted runs, nearest rank. */
function countedPercentile(
  counts: readonly DurationCount[],
  p: number,
): number | null {
  const known = counts
    .flatMap(({ durationMs, runs }) =>
      durationMs === null ? [] : [{ durationMs, runs }],
    )
    .sort((a, b) => a.durationMs - b.durationMs);
  const rank = Math.ceil(p * known.reduce((sum, c) => sum + c.runs, 0));
  let passed = 0;
  for (const { durationMs, runs } of known) {
    passed += runs;
    if (passed >= rank) return Math.round(durationMs);
  }
  return null;
}

/**
 * The change shown under a KPI, in percent of the previous value: the DMS
 * KPI card prints it with "%", so the success rate is no exception.
 * `null` when it would mislead: too few runs to compare with, or a previous
 * value of 0, which no percentage measures.
 */
function kpiDelta(
  value: number,
  previous: number,
  previousRuns: number,
): number | null {
  if (previousRuns < MIN_COMPARED_RUNS) return null;
  if (previous === 0) return value === 0 ? 0 : null;
  return deltaPercent(value, previous);
}

/**
 * Bucket width of a sparkline: hours for a window up to two days, days
 * beyond.
 */
export function bucketMs(window: KpiWindow): number {
  const span = window.to.getTime() - window.from.getTime();
  return span <= 2 * MS_PER_DAY ? MS_PER_HOUR : MS_PER_DAY;
}

/** How far the clocks of `timeZone` are ahead of UTC at `at`, in milliseconds. */
function utcOffset(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const local = Date.UTC(
    read("year"),
    read("month") - 1,
    read("day"),
    read("hour"),
    read("minute"),
    read("second"),
  );
  return local - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * Start of every bucket of a window, oldest first. Hours start on the hour,
 * so a bar reads "13:00–14:00" rather than "13:07–14:07"; days start where
 * the window does, the reader's midnight for the period presets, and at the
 * same time of the reader's clock on the days after a change to or from summer
 * time.
 */
export function bucketStarts(window: KpiWindow): Date[] {
  const step = bucketMs(window);
  const first =
    step === MS_PER_HOUR
      ? Math.floor(window.from.getTime() / MS_PER_HOUR) * MS_PER_HOUR
      : window.from.getTime();
  const starts: Date[] = [];
  const end = window.to.getTime();
  const { timeZone } = window;
  const offset = (t: number): number =>
    step === MS_PER_DAY && timeZone ? utcOffset(new Date(t), timeZone) : 0;
  for (let t = first; ; t += step) {
    const start = t + offset(first) - offset(t);
    if (start >= end) return starts;
    starts.push(new Date(start));
  }
}

/**
 * A sparkline point per bucket. A count is 0 in an empty bucket; a rate or a
 * duration has no value there, so the line carries the last one on instead
 * of dropping to 0 (and starts on the first one known). No value at all, no
 * line.
 */
function sparklineOf(metric: KpiMetric, buckets: readonly Tally[]): number[] {
  const values = buckets.map(METRIC_VALUE[metric]);
  const firstKnown = values.find((v): v is number => v !== null);
  if (firstKnown === undefined) return [];
  let last = firstKnown;
  return values.map((v) => {
    if (v !== null) last = v;
    return v ?? last;
  });
}

/**
 * A KPI card's payload: the value, the comparison and a sparkline. `compared`
 * is the tally of the compared window, when the period compares.
 */
export function kpiPayload(
  metric: KpiMetric,
  current: WindowTally,
  compared?: Tally,
): KpiPayload {
  const value = METRIC_VALUE[metric](current.total);
  const payload: KpiPayload = {
    sparkline: sparklineOf(metric, current.buckets),
  };
  if (value !== null) payload.value = value;
  if (compared) {
    const previous = METRIC_VALUE[metric](compared);
    if (previous !== null) payload.previousValue = previous;
    payload.delta =
      value !== null && previous !== null
        ? kpiDelta(value, previous, compared.total)
        : null;
  }
  return payload;
}
