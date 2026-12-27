import type { RunCounts } from "../../stats/health";
import { MS_PER_HOUR } from "../../types/constants";
import {
  bucketMs,
  bucketStarts,
  type DurationCount,
  type KpiWindow,
  type Tally,
  tallyOf,
  type WindowTally,
} from "../../stats/kpi";
import { procedureRuns } from "./procedure_run.model";
import type { StatsWindow } from "./stats.model";

/** How many production runs started in `[from, to]` ended each way. */
export async function countsBetween(from: Date, to: Date): Promise<RunCounts> {
  const perStatus = await procedureRuns.countPerStatus({ from, to });
  let total = 0;
  for (const runs of perStatus.values()) total += runs;
  return {
    total,
    ok: perStatus.get("ok") ?? 0,
    failed: perStatus.get("failed") ?? 0,
  };
}

/**
 * The counts of every hour from `starts[0]`, gathered by the day, of 23, 24 or
 * 25 hours, that holds it.
 */
function byDay(
  hours: ReadonlyMap<number, DurationCount[]>,
  starts: readonly Date[],
): Map<number, DurationCount[]> {
  const days = new Map<number, DurationCount[]>();
  for (const [hour, counts] of hours) {
    const at = Number(starts[0]) + hour * MS_PER_HOUR;
    const day = starts.findLastIndex((start) => Number(start) <= at);
    days.set(day, [...(days.get(day) ?? []), ...counts]);
  }
  return days;
}

/**
 * The tally of a window and of each of its buckets, oldest first; a run past
 * the last bucket counts in the window alone. With `durations`, the runs are
 * counted by duration too, for the 95th percentile, which no query computes.
 */
export async function windowTally(
  window: KpiWindow,
  durations: boolean,
): Promise<WindowTally> {
  const starts = bucketStarts(window);
  const query = { from: window.from, to: window.to };
  const first = starts[0] ?? window.from;
  const width = bucketMs(window);
  const isEven = starts.every(
    (start, i) => Number(start) === Number(first) + i * width,
  );
  const step = isEven ? width : MS_PER_HOUR;
  const counted = durations
    ? await procedureRuns.countPerBucketAndDuration(query, first, step)
    : await procedureRuns.countPerBucket(query, first, step);
  const counts = isEven ? counted : byDay(counted, starts);
  return {
    total: tallyOf([...counts.values()].flat()),
    buckets: starts.map((_, i) => tallyOf(counts.get(i) ?? [])),
  };
}

/** The tally of the compared window, when the window compares. */
export async function comparedTally(
  window: StatsWindow,
  durations: boolean,
): Promise<Tally | undefined> {
  if (!window.compareFrom || !window.compareTo) return undefined;
  const from = window.compareFrom;
  const to = window.compareTo;
  if (durations) {
    return tallyOf(await procedureRuns.countPerDuration({ from, to }));
  }
  return { ...(await countsBetween(from, to)), p95DurationMs: null };
}
