import type {
  ProcedureRunOutcome,
  RunProcedureOptions,
} from "@antelopejs/interface-dms-automation";
import { procedureRuns } from "../db/models/procedure_run.model";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { readTriggerPayload } from "../runtime/boundRunLog";
import { hasBlockingIssue, hasTrigger } from "../runtime/graphIssues";
import { shareRun } from "../runtime/recentRuns";
import { findTriggerNode, noTriggerToRun } from "../runtime/runProcedure";
import { subscriptions } from "../runtime/subscriptions";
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
    const summary = await procedureRuns.newest(procedureId, {
      tests: false,
      before,
    });
    if (!summary) break;
    before = new Date(summary.startedAt);
    if (summary.triggerNodeId !== triggerNodeId) continue;
    const run = await procedureRuns.get(summary._id);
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
 * Run now: the saved `graph` of `procedureId`, from the given trigger (the
 * manual one or the first by default), with the given payload, or the last
 * real payload of that trigger when none is given. A graph enabling would
 * refuse, such as one with no trigger or a step missing its settings, is
 * refused with its issues rather than stored as a failed production run. A
 * trigger named but not in the graph gives 404 first.
 * What the run-now route and `RunProcedure` share; returns the run.
 */
export async function runNow(
  procedureId: string,
  graph: ProcedureGraph,
  { triggerNodeId, ...request }: RunProcedureOptions,
): Promise<ProcedureRun> {
  const trigger = findTriggerNode(graph, triggerNodeId);
  if (triggerNodeId && !trigger) {
    throw noTriggerToRun(triggerNodeId, `procedure "${procedureId}"`);
  }
  const issues = issuesOf(graph, true);
  if (hasBlockingIssue(issues)) {
    const toast = hasTrigger(graph)
      ? undefined
      : `${API_MESSAGES}.noTriggerToRun`;
    throw graphRefusal(issues, toast);
  }
  const payload = Object.hasOwn(request, "payload")
    ? request.payload
    : ((trigger &&
        (await lastPayloadOf(procedureId, trigger.id)).last?.payload) ??
      {});
  return await subscriptions.runNow(procedureId, payload, triggerNodeId);
}

/** How a run ended, for the code that started it. */
export function runResult({
  _id: runId,
  status,
  errorMessage,
}: ProcedureRun): ProcedureRunOutcome {
  return errorMessage ? { runId, status, errorMessage } : { runId, status };
}
