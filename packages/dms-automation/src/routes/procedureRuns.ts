import type {
  ProcedureRunOutcome,
  RunProcedureOptions,
} from "@antelopejs/interface-dms-automation";
import type { Procedure } from "../db/tables/procedure.table";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { readTriggerPayload } from "../runtime/boundRunLog";
import { hasBlockingIssue, hasTrigger } from "../runtime/graphIssues";
import { findRun, newestProductionRun, shareRun } from "../runtime/recentRuns";
import { runningStep } from "../runtime/runCause";
import {
  executeProcedure,
  findTriggerNode,
  noTriggerToRun,
} from "../runtime/runProcedure";
import { templates } from "../runtime/templateCacheState";
import type { ProcedureGraph } from "../types/graph";
import { graphRefusal, issuesOf } from "./procedureChecks";
import { API_MESSAGES } from "./requests";

/** How many production runs Run now looks back through for a payload it kept. */
const PAYLOAD_LOOKBACK = 50;

/**
 * The payload of the last production run that started from a trigger and
 * kept it. `tooLarge` tells that a newer call was too big to be kept.
 */
export async function lastPayloadOf(
  procedureId: string,
  triggerNodeId: string,
) {
  let before = new Date();
  let tooLarge = false;
  for (let i = 0; i < PAYLOAD_LOOKBACK; i++) {
    const summary = await newestProductionRun(procedureId, before);
    if (!summary) break;
    before = new Date(summary.startedAt);
    if (summary.triggerNodeId !== triggerNodeId) continue;
    const run = await findRun(summary._id);
    const stored = readTriggerPayload(run?.triggerPayload);
    if (!stored.kept) {
      tooLarge = true;
      continue;
    }
    const last = {
      runId: summary._id,
      triggerNodeId: summary.triggerNodeId,
      startedAt: before.toISOString(),
      payload: stored.payload,
    };
    return { last, tooLarge };
  }
  return { last: null, tooLarge };
}

/**
 * How a run started from a route ended: its status, and a warning the
 * DMS shows in place of the success toast when it failed. The page that opens
 * the run next finds it, even before the event store returns it.
 */
export async function runOutcome(run: ProcedureRun, warnOnFailure: boolean) {
  await shareRun(run);
  const { _id: runId, status } = run;
  return status === "failed" && warnOnFailure
    ? { runId, status, warning: `${API_MESSAGES}.runFailed` }
    : { runId, status };
}

/**
 * Run now: the saved `graph` of `procedure`, from the given trigger (the
 * manual one or the first by default), with the given payload, or the last
 * real payload of that trigger when none is given. A graph enabling would
 * refuse, such as one with no trigger or a step missing its settings, is
 * refused with its issues rather than stored as a failed production run. A
 * trigger named but not in the graph gives 404 first.
 * What the run-now route and `RunProcedure` share; returns the run. Called by
 * a step (an action calling `RunProcedure`), the run is caused by the step's
 * run.
 */
export async function runNow(
  procedure: Procedure,
  graph: ProcedureGraph,
  { triggerNodeId, ...request }: RunProcedureOptions,
): Promise<ProcedureRun> {
  const trigger = findTriggerNode(graph, triggerNodeId);
  if (triggerNodeId && !trigger) {
    throw noTriggerToRun(triggerNodeId, `procedure "${procedure._id}"`);
  }
  const issues = issuesOf(graph, true);
  if (!trigger || hasBlockingIssue(issues)) {
    const toast = hasTrigger(graph)
      ? undefined
      : `${API_MESSAGES}.noTriggerToRun`;
    throw graphRefusal(issues, toast);
  }
  const payload = Object.hasOwn(request, "payload")
    ? request.payload
    : ((await lastPayloadOf(procedure._id, trigger.id)).last?.payload ?? {});
  return await executeProcedure(
    procedure,
    graph,
    { triggerNodeId: trigger.id, payload },
    templates,
    { kind: "run", startedBy: runningStep() },
  );
}

export function runResult({
  _id: runId,
  status,
  errorMessage,
}: ProcedureRun): ProcedureRunOutcome {
  return errorMessage ? { runId, status, errorMessage } : { runId, status };
}
