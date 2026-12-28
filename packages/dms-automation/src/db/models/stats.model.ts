import { GetModel } from "@antelopejs/interface-database-decorators";
import type { CellSublineValue } from "@antelopejs/interface-dms/base/table-view";
import type {
  BlockText,
  ComposedText,
} from "@antelopejs/interface-dms/base/types";
import { hasTrigger } from "../../runtime/graphIssues";
import {
  type StepName,
  stepName,
  type TriggerSummary,
  triggersOf,
} from "../../runtime/describe";
import { retentionCutoff, runsKeptDays } from "../../runtime/retention";
import { armErrorOf } from "../../runtime/armErrors";
import {
  asParam,
  errorText,
  stepText,
  triggerText,
  triggerTypeText,
} from "../../runtime/wording";
import {
  type FailureStreak,
  type HealthProcedure,
  type ProcedureHealth,
  type ProcedureState,
  procedureHealth,
  type WindowCounts,
} from "../../stats/health";
import { DATABASE_NAME, MS_PER_DAY } from "../../types/constants";
import { failuresAfter, newestOfEach } from "./last_runs.model";
import {
  type ParsedProcedure,
  parsedProcedure,
  parsedProcedures,
} from "./parsed_procedures.model";
import { ProcedureModel } from "./procedure.model";
import {
  type StatsRun,
  procedureRuns as storedRuns,
} from "./procedure_run.model";

/**
 * How far back the last run and the failure streak of a procedure are read,
 * whatever the window: a procedure that last ran three weeks ago and failed is
 * still failing. As far back as runs are kept (`runs.retentionDays`), every
 * run when they are kept forever.
 */
function lookbackStart(now: Date): Date {
  const days = runsKeptDays();
  return days > 0 ? retentionCutoff(days, now) : new Date(0);
}

/** The window the procedure states and the list figures are computed over. */
const STATE_WINDOW_MS = 7 * MS_PER_DAY;

/** A time window, with the window it is compared to. */
export interface StatsWindow {
  from: Date;
  to: Date;
  compareFrom?: Date;
  compareTo?: Date;
  /** The reader's IANA time zone, once the dashboard has told it. */
  timeZone?: string;
}

/** Raw period query parameters, as the DMS period scope appends them. */
export interface PeriodQuery {
  from?: string;
  to?: string;
  compareFrom?: string;
  compareTo?: string;
}

function validDate(raw: string | undefined): Date | undefined {
  if (!raw) return undefined;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * The window a period query asks for. Without one: the last 7 days, compared
 * with the 7 days before, which is what a widget fetching before its period
 * scope resolves reads.
 */
export function windowOf(
  query: PeriodQuery,
  now: Date = new Date(),
): StatsWindow {
  const to = validDate(query.to) ?? now;
  const from =
    validDate(query.from) ?? new Date(to.getTime() - STATE_WINDOW_MS);
  const window: StatsWindow = { from, to };
  const compareFrom = validDate(query.compareFrom);
  const compareTo = validDate(query.compareTo);
  if (compareFrom && compareTo) {
    window.compareFrom = compareFrom;
    window.compareTo = compareTo;
  }
  return window;
}

/** A procedure with what its graph says. */
interface ProcedureFacts extends ParsedProcedure {
  triggers: TriggerSummary[];
}

/** What the stats answers read of one procedure's production runs. */
interface ProcedureRuns {
  /** Its newest run. */
  last: StatsRun | undefined;
  streak: FailureStreak;
  /** Its newest failed run. */
  lastFailed: StatsRun | undefined;
}

/** The procedures a stats answer is about, and how far back it reads runs. */
export interface StatsScope {
  now: Date;
  /** Runs are read from here on: the lookback, or an older window's start. */
  since: Date;
  procedures: ProcedureFacts[];
  byId: Map<string, ProcedureFacts>;
}

/** Everything a stats answer about the procedures' health is computed from. */
export interface StatsContext extends StatsScope {
  /** The production runs of each procedure that ran since `since`, by id. */
  runsOf: Map<string, ProcedureRuns>;
}

async function oneProcedure(id: string): Promise<ParsedProcedure[]> {
  const stored = await GetModel(ProcedureModel, DATABASE_NAME).get(id);
  return stored ? [parsedProcedure(stored)] : [];
}

const NO_STREAK: FailureStreak = { length: 0 };

/**
 * What the stats answers read of the production runs of each procedure given
 * that ran since `from`, in as many reads however many procedures there are:
 * its last failed run and its last other run, then the failures since that one.
 */
async function runsPerProcedure(
  from: Date,
  procedureIds: readonly string[],
): Promise<Map<string, ProcedureRuns>> {
  const [lastFailed, lastOther] = await Promise.all([
    newestOfEach({ from, status: "failed" }, procedureIds),
    newestOfEach({ from, exceptStatus: "failed" }, procedureIds),
  ]);
  const mayBeFailing = [...lastFailed].flatMap(([id, { startedAt }]) => {
    const other = lastOther.get(id);
    return other && other.startedAt > startedAt ? [] : [id];
  });
  const streaks = await failuresAfter(from, mayBeFailing, lastOther);
  return new Map(
    procedureIds.flatMap((id) => {
      const streak = streaks.get(id);
      const last = (streak ? lastFailed : lastOther).get(id);
      return last
        ? [
            [
              id,
              {
                last,
                streak: streak ?? NO_STREAK,
                lastFailed: lastFailed.get(id),
              },
            ] as const,
          ]
        : [];
    }),
  );
}

/**
 * Load the procedures, or the one `procedureId` names, and how far back a
 * stats answer reads their runs: the lookback, or `earliest` when that is
 * older.
 */
export async function loadStatsScope(
  earliest?: Date,
  now: Date = new Date(),
  procedureId?: string,
): Promise<StatsScope> {
  const parsed = await (procedureId
    ? oneProcedure(procedureId)
    : parsedProcedures());
  const procedures = parsed.map(({ procedure, graph }) => ({
    procedure,
    graph,
    triggers: graph ? triggersOf(graph) : [],
  }));
  const lookback = lookbackStart(now);
  return {
    now,
    since: earliest && earliest < lookback ? earliest : lookback,
    procedures,
    byId: new Map(procedures.map((p) => [p.procedure._id, p])),
  };
}

/**
 * The stats scope with what a stats answer reads of each procedure's
 * production runs, read for the procedures that ran since its start.
 */
export async function loadStatsContext(
  earliest?: Date,
  now: Date = new Date(),
  procedureId?: string,
): Promise<StatsContext> {
  const scope = await loadStatsScope(earliest, now, procedureId);
  const ids = [...scope.byId.keys()];
  return { ...scope, runsOf: await runsPerProcedure(scope.since, ids) };
}

/**
 * How many production runs of each procedure started at or after `from`,
 * one procedure's alone when given.
 */
async function countsSince(
  from: Date,
  procedureId?: string,
): Promise<Map<string, WindowCounts>> {
  const runs = storedRuns;
  const [all, ok, failed] = await Promise.all([
    runs.countPerProcedure({ from, procedureId }),
    runs.countPerProcedure({ from, procedureId, status: "ok" }),
    runs.countPerProcedure({ from, procedureId, status: "failed" }),
  ]);
  const counts = new Map<string, WindowCounts>();
  for (const [id, { runs: total, avgDurationMs }] of all) {
    counts.set(id, {
      runs: total,
      ok: ok.get(id)?.runs ?? 0,
      failed: failed.get(id)?.runs ?? 0,
      avgDurationMs: avgDurationMs === null ? null : Math.round(avgDurationMs),
    });
  }
  return counts;
}

const NO_RUNS: WindowCounts = {
  runs: 0,
  ok: 0,
  failed: 0,
  avgDurationMs: null,
};

/** What the health rules read of a procedure, its runs aside. */
function healthSubject({ procedure, graph }: ProcedureFacts): HealthProcedure {
  const subject: HealthProcedure = {
    _id: procedure._id,
    enabled: procedure.enabled,
    hasTrigger: graph ? hasTrigger(graph) : false,
  };
  if (procedure.pausedAt) subject.pausedAt = procedure.pausedAt;
  const armError = armErrorOf(procedure);
  if (armError) subject.armError = armError;
  return subject;
}

/**
 * How many procedures fail, read from the last run of each enabled one alone:
 * every page of the dashboard waits for this count, which its menu shows.
 */
export async function failingCount(): Promise<number> {
  const { since, procedures } = await loadStatsScope();
  const enabled = procedures.filter(({ procedure }) => procedure.enabled);
  const newest = await newestOfEach(
    { from: since },
    enabled.map(({ procedure }) => procedure._id),
  );
  return enabled.filter((facts) => {
    const last = newest.get(facts.procedure._id);
    const digest = { last, streak: NO_STREAK, inWindow: NO_RUNS };
    return procedureHealth(healthSubject(facts), digest).state === "failing";
  }).length;
}

/** Health of every procedure of the context over the window, keyed by id. */
export async function healthByProcedure(
  ctx: StatsContext,
  since: Date = new Date(ctx.now.getTime() - STATE_WINDOW_MS),
): Promise<Map<string, ProcedureHealth>> {
  const from = since > ctx.since ? since : ctx.since;
  const [only, ...others] = ctx.procedures;
  const counts = await countsSince(
    from,
    only && others.length === 0 ? only.procedure._id : undefined,
  );
  const out = new Map<string, ProcedureHealth>();
  for (const facts of ctx.procedures) {
    const { procedure } = facts;
    const runs = ctx.runsOf.get(procedure._id);
    out.set(
      procedure._id,
      procedureHealth(healthSubject(facts), {
        last: runs?.last,
        streak: runs?.streak ?? NO_STREAK,
        inWindow: counts.get(procedure._id) ?? NO_RUNS,
      }),
    );
  }
  return out;
}

/** The newest failed run of a procedure since the context's start. */
export function lastFailedOfProcedure(
  ctx: StatsContext,
  procedureId: string,
): StatsRun | undefined {
  return ctx.runsOf.get(procedureId)?.lastFailed;
}

/** Runs the strip of last runs of the procedures list draws. */
const LISTED_RUNS = 12;

/** The newest production runs since the context's start, newest first. */
export async function newestRuns(
  ctx: StatsScope,
  count: number,
): Promise<StatsRun[]> {
  return await storedRuns.newestForStats({ from: ctx.since }, count);
}

/** The newest failed production run since the context's start. */
export async function newestFailedRun(
  ctx: StatsScope,
): Promise<StatsRun | undefined> {
  const [run] = await storedRuns.newestForStats(
    { from: ctx.since, status: "failed" },
    1,
  );
  return run;
}

/** The step a failed run stopped at, named from the procedure's graph. */
export function failedStepOf(
  ctx: StatsScope,
  run: Pick<StatsRun, "procedureId" | "failedNodeId">,
): StepName | undefined {
  if (!run.failedNodeId) return undefined;
  const graph = ctx.byId.get(run.procedureId)?.graph;
  return graph
    ? stepName(graph, run.failedNodeId)
    : { nodeId: run.failedNodeId };
}

/** Name of a procedure, or `undefined` once it was deleted. */
export function procedureNameOf(
  ctx: StatsScope,
  procedureId: string,
): string | undefined {
  return ctx.byId.get(procedureId)?.procedure.name;
}

/** A bar of the strip of last runs, linking to its trace. */
interface RecentRunCell {
  runId: string;
  status: string;
  startedAt: string;
  errorMessage: string | null;
}

/** One row of the procedures list. */
export interface ProcedureSummaryRow {
  procedureId: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Type id of the first trigger, `null` for a draft. */
  trigger: string | null;
  /** Type ids of every trigger, for the trigger filter. */
  triggerTypes: string[];
  /** The first trigger, structured. */
  triggerSummary: TriggerSummary | null;
  /** Every trigger, structured: the search reads their paths and schedules. */
  triggers: TriggerSummary[];
  /** The first trigger in words, the first line of its cell. */
  triggerText: BlockText;
  /**
   * The first trigger's type under its settings, and how many triggers
   * follow; `null` when the text names the only trigger.
   */
  triggerTypeText: BlockText | null;
  /** How many triggers the graph has. */
  triggerCount: number;
  status: ProcedureState;
  /** What the state rests on, under its status pill. */
  statusDetail: CellSublineValue | null;
  /** Why a trigger failed to arm, else the error of the last failed run. */
  lastError: string | null;
  lastRunAt: string | null;
  lastRunId: string | null;
  /** The last runs, oldest first, for the `automation:last-runs` display. */
  lastRuns: RecentRunCell[];
  successRate: number | null;
  avgDurationMs: number | null;
  runs: number;
  failed: number;
  failingSince: string | null;
  failedStep: StepName | null;
  version: number;
  updatedAt: string | null;
}

const DETAIL = "dms_automation.procedures.detail";

/**
 * Under the type of the first trigger, how many more the procedure has
 * ("Webhook · +2 more"): the cell names only the first one.
 */
function triggersTypeText(triggers: TriggerSummary[]): BlockText | null {
  const typeText = triggerTypeText(triggers[0]);
  const more = triggers.length - 1;
  if (more < 1) return typeText;
  const count = { type: "count", value: more } as const;
  return typeText
    ? {
        key: `${DETAIL}.moreTriggers`,
        params: { type: asParam(typeText), count },
      }
    : { key: `${DETAIL}.moreTriggersOnly`, params: { count } };
}

/**
 * Why a failing procedure fails: the trigger that cannot arm, or the error of
 * its last run, the step it stopped at and since when it fails.
 */
function failingDetail(
  health: ProcedureHealth,
  failedStep: StepName | null,
): ComposedText {
  if (health.armError) {
    const { code, params } = health.armError;
    return {
      key: `${DETAIL}.triggerError`,
      params: {
        error: { key: `dms_automation.editor.problems.codes.${code}`, params },
      },
    };
  }
  const step = stepText(failedStep);
  const params = {
    error: errorText(health.lastRun?.errorMessage),
    count: { type: "count", value: health.failureStreak } as const,
    since: {
      type: "relative",
      value: (health.failingSince ?? new Date()).toISOString(),
    } as const,
  };
  return step
    ? { key: `${DETAIL}.failingAt`, params: { ...params, step: asParam(step) } }
    : { key: `${DETAIL}.failing`, params };
}

/**
 * The line under the status pill: why it fails, how many runs failed in the
 * window of a degraded one, or that an enabled one never ran yet (healthy,
 * as no failure was seen, but nothing proves it works either).
 */
function statusDetailOf(
  health: ProcedureHealth,
  lastFailed: StatsRun | undefined,
  failedStep: StepName | null,
): CellSublineValue | null {
  switch (health.state) {
    case "failing":
      return failingDetail(health, failedStep);
    case "degraded":
      return {
        key: `${DETAIL}.degraded`,
        params: {
          failed: health.failed,
          runs: health.runs,
          error: errorText(lastFailed?.errorMessage),
        },
      };
    case "healthy":
      return health.lastRun
        ? null
        : { text: `$${DETAIL}.noRunYet`, tone: "muted" };
    default:
      return null;
  }
}

/**
 * A success rate in whole percents, rounded down: one failure in 300 runs
 * reads 99%, never a perfect 100%.
 */
function wholePercent({ ok, failed }: ProcedureHealth): number | null {
  const ended = ok + failed;
  return ended === 0 ? null : Math.floor((ok * 100) / ended) / 100;
}

function summaryRow(
  ctx: StatsContext,
  facts: ProcedureFacts,
  health: ProcedureHealth,
  recent: readonly StatsRun[] = [],
): ProcedureSummaryRow {
  const { procedure, triggers } = facts;
  const lastFailed = lastFailedOfProcedure(ctx, procedure._id);
  const failedStep =
    health.state === "failing" && health.lastRun?.status === "failed"
      ? (failedStepOf(ctx, health.lastRun) ?? null)
      : null;
  return {
    procedureId: procedure._id,
    name: procedure.name,
    description: procedure.description ?? "",
    enabled: procedure.enabled,
    trigger: triggers[0]?.typeId ?? null,
    triggerTypes: [...new Set(triggers.map((t) => t.typeId))],
    triggerSummary: triggers[0] ?? null,
    triggers,
    triggerText: triggerText(triggers[0]),
    triggerTypeText: triggersTypeText(triggers),
    triggerCount: triggers.length,
    status: health.state,
    statusDetail: statusDetailOf(health, lastFailed, failedStep),
    lastError: health.triggerError ?? lastFailed?.errorMessage ?? null,
    lastRunAt: health.lastRun
      ? new Date(health.lastRun.startedAt).toISOString()
      : null,
    lastRunId: health.lastRun?._id ?? null,
    lastRuns: recent.toReversed().map((r) => ({
      runId: r._id,
      status: r.status,
      startedAt: new Date(r.startedAt).toISOString(),
      errorMessage: r.errorMessage ?? null,
    })),
    successRate: wholePercent(health),
    avgDurationMs: health.avgDurationMs,
    runs: health.runs,
    failed: health.failed,
    failingSince: health.failingSince?.toISOString() ?? null,
    failedStep,
    version: procedure.version,
    updatedAt: procedure.updated_at
      ? new Date(procedure.updated_at).toISOString()
      : null,
  };
}

async function summaryRows(ctx: StatsContext): Promise<ProcedureSummaryRow[]> {
  const idsThatRan = [...ctx.runsOf.keys()];
  const [health, recent] = await Promise.all([
    healthByProcedure(ctx),
    storedRuns.newestPerProcedure({ from: ctx.since }, idsThatRan, LISTED_RUNS),
  ]);
  return ctx.procedures.flatMap((facts) => {
    const id = facts.procedure._id;
    const factsHealth = health.get(id);
    return factsHealth
      ? [summaryRow(ctx, facts, factsHealth, recent.get(id))]
      : [];
  });
}

/** The procedures list: one row per procedure, its state over 7 days. */
export async function getProceduresSummary(
  now: Date = new Date(),
): Promise<ProcedureSummaryRow[]> {
  return await summaryRows(await loadStatsContext(undefined, now));
}

/** One procedure's row, without the summary of every other one. */
export async function getProcedureSummary(
  procedureId: string,
  now: Date = new Date(),
): Promise<ProcedureSummaryRow | undefined> {
  const [row] = await summaryRows(
    await loadStatsContext(undefined, now, procedureId),
  );
  return row;
}
