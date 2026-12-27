import {
  Controller,
  Get,
  HTTPResult,
  Parameter,
} from "@antelopejs/interface-api";
import { AuthOwnerOnly, AuthRawUser } from "@antelopejs/interface-dms/auth";
import type { User } from "@antelopejs/interface-dms/auth/db";
import { procedureRuns } from "../db/models/procedure_run.model";
import {
  loadStatsContext,
  loadStatsScope,
  type PeriodQuery,
  type StatsWindow,
  windowOf,
} from "../db/models/stats.model";
import { comparedTally, windowTally } from "../db/models/window_tally.model";
import type { QueryValue } from "../data/procedures-query";
import { QueryParameters, ReaderTimeZone } from "./queryParameters";
import {
  isPeriodPreset,
  PROCEDURES_URL,
  recipeActions,
  RUNS_PERIOD_SCOPE,
  RUNS_URL,
  TRACE_URL,
} from "../pages/shared";
import { healthBanner } from "../stats/health-banner";
import { isKpiMetric, kpiPayload } from "../stats/kpi";
import {
  attentionRows,
  healthHero,
  procedureCounts,
  recentRunItems,
  runsPerDayChart,
  triggerCounts,
} from "../stats/overview";
import { MS_PER_DAY } from "../types/constants";
import { isString } from "../types/guards";

/**
 * The longest window a stats route reads: a year. Its cost grows with the
 * window, and nothing on the dashboards asks for more.
 */
const MAX_WINDOW_MS = 366 * MS_PER_DAY;

/**
 * A date of the query, or a 400 when it is there but not a date, a bare
 * `?from` included.
 */
function checkedDate(name: string, raw: QueryValue): string | undefined {
  if (raw === undefined) return undefined;
  if (raw === true || Number.isNaN(new Date(raw).getTime())) {
    throw new HTTPResult(400, { error: `"${name}" is not a date` });
  }
  return raw;
}

function checkedSpan(from: Date, to: Date, what: string): void {
  const span = to.getTime() - from.getTime();
  if (span <= 0) {
    throw new HTTPResult(400, { error: `${what} ends before it starts` });
  }
  if (span > MAX_WINDOW_MS) {
    throw new HTTPResult(400, { error: `${what} is longer than a year` });
  }
}

/**
 * A period query, with the preset and the comparison the DMS period scope
 * names them by.
 */
export type PresetQuery = {
  [Name in keyof PeriodQuery | "preset" | "comparison"]?: QueryValue;
};

/**
 * The presets that end now: the page computes their range once a minute, so
 * a run of the last seconds would fall after `to` until the next minute.
 */
const SLIDING_PRESETS = new Set(["last-hour", "last-24h"]);

/** The window moved forward by `ms`, its comparison with it. */
function shifted(window: StatsWindow, ms: number): StatsWindow {
  const move = (date: Date) => new Date(date.getTime() + ms);
  const out: StatsWindow = { from: move(window.from), to: move(window.to) };
  if (window.compareFrom && window.compareTo) {
    out.compareFrom = move(window.compareFrom);
    out.compareTo = move(window.compareTo);
  }
  return out;
}

/**
 * The window a period query asks for, or a 400: a date that is not one, a
 * window that ends before it starts or spans more than a year, rather than
 * a silent default or minutes of work. A sliding preset ends at the request,
 * not at the minute the page computed it. The compared window is the one the
 * scope resolved (the period before, or the same window a year earlier);
 * "none" compares with nothing, whatever dates come with it.
 */
export function periodWindow(
  { preset, comparison, ...query }: PresetQuery,
  now: Date = new Date(),
): StatsWindow {
  if (comparison === "none") {
    delete query.compareFrom;
    delete query.compareTo;
  }
  const dates: PeriodQuery = {
    from: checkedDate("from", query.from),
    to: checkedDate("to", query.to),
    compareFrom: checkedDate("compareFrom", query.compareFrom),
    compareTo: checkedDate("compareTo", query.compareTo),
  };
  let window = windowOf(dates, now);
  checkedSpan(window.from, window.to, "the period");
  if (window.compareFrom && window.compareTo) {
    checkedSpan(window.compareFrom, window.compareTo, "the compared period");
  }
  const late = now.getTime() - window.to.getTime();
  if (isString(preset) && SLIDING_PRESETS.has(preset) && late > 0) {
    window = shifted(window, late);
  }
  return window;
}

/** The earliest date a window (and its comparison) reaches back to. */
function earliestOf(window: StatsWindow): Date {
  return window.compareFrom && window.compareFrom < window.from
    ? window.compareFrom
    : window.from;
}

/**
 * The window, without its comparison when the runs kept do not reach back to
 * it: past the retention (30 days by default), or before the first run, the
 * compared period is empty and every change would read "new". The same
 * window a year earlier is past the default retention: the cards then show
 * no change rather than a comparison with nothing.
 */
async function withKeptComparison(window: StatsWindow): Promise<StatsWindow> {
  if (!window.compareFrom) return window;
  if (await procedureRuns.hasRunBefore(window.compareFrom)) return window;
  return { from: window.from, to: window.to };
}

/**
 * A KPI card's payload for one metric over a period: shared by the overview
 * and the run history, which ask for the same figures.
 */
export async function kpiAnswer(
  metric: string,
  query: PresetQuery,
  timeZone?: string,
) {
  if (!isKpiMetric(metric)) {
    throw new HTTPResult(404, { error: `unknown metric "${metric}"` });
  }
  const window = {
    ...(await withKeptComparison(periodWindow(query))),
    timeZone,
  };
  const durations = metric === "duration-p95";
  const [current, compared] = await Promise.all([
    windowTally(window, durations),
    comparedTally(window, durations),
  ]);
  return kpiPayload(metric, current, compared);
}

/**
 * Every figure counts production runs only: test runs from the builder never
 * move a KPI or a procedure's state.
 */
@AuthOwnerOnly()
export class StatsController extends Controller("/api/automation/stats") {
  /** The period scope sends its preset too: the run history opens on it. */
  @Get("/health")
  async health(
    @AuthRawUser() _user: User,
    @QueryParameters("from", "to", "preset") query: PresetQuery,
  ) {
    const { preset } = query;
    const window = periodWindow(query);
    const hero = await healthHero(
      await loadStatsContext(earliestOf(window)),
      window,
    );
    return healthBanner(hero, {
      runsUrl: RUNS_URL,
      runsPeriod: isPeriodPreset(preset)
        ? { scope: RUNS_PERIOD_SCOPE, preset }
        : undefined,
      traceUrl: TRACE_URL,
      proceduresUrl: PROCEDURES_URL,
      recipes: recipeActions(),
    });
  }

  @Get("/kpi/:metric")
  async kpi(
    @AuthRawUser() _user: User,
    @Parameter("metric", "param") metric: string,
    @QueryParameters(
      "from",
      "to",
      "compareFrom",
      "compareTo",
      "preset",
      "comparison",
    )
    query: PresetQuery,
    @ReaderTimeZone() timeZone?: string,
  ) {
    return kpiAnswer(metric, query, timeZone);
  }

  /** Compared as the KPIs are: the window the scope resolved, kept runs only. */
  @Get("/runs-per-day")
  async runsPerDay(
    @AuthRawUser() _user: User,
    @QueryParameters(
      "from",
      "to",
      "compareFrom",
      "compareTo",
      "preset",
      "comparison",
    )
    query: PresetQuery,
    @ReaderTimeZone() timeZone?: string,
  ) {
    const window = await withKeptComparison(periodWindow(query));
    return runsPerDayChart({ ...window, timeZone });
  }

  /** Failing and paused whatever the period; degraded over the period. */
  @Get("/attention")
  async attention(
    @AuthRawUser() _user: User,
    @QueryParameters("from", "to", "preset") query: PresetQuery,
  ) {
    const window = periodWindow(query);
    return await attentionRows(
      await loadStatsContext(window.from),
      window.from,
    );
  }

  @Get("/recent-runs")
  async recentRuns(@AuthRawUser() _user: User) {
    return {
      items: await recentRunItems(await loadStatsScope(), TRACE_URL),
    };
  }

  @Get("/procedures")
  async procedures(@AuthRawUser() _user: User) {
    return {
      items: await procedureCounts(await loadStatsContext(), PROCEDURES_URL),
    };
  }

  @Get("/triggers")
  async triggers(@AuthRawUser() _user: User) {
    return { items: triggerCounts(await loadStatsScope()) };
  }
}
