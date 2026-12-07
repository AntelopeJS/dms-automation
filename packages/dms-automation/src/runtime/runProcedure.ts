import { HTTPResult } from "@antelopejs/interface-api";
import { Logging } from "@antelopejs/interface-core/logging";
import { GetModel } from "@antelopejs/interface-database-decorators";
import type { ProcedureOrigin } from "@antelopejs/interface-dms-automation";
import { instanceId } from "../cluster/instance";
import { ProcedureModel } from "../db/models/procedure.model";
import { ProcedureRunModel } from "../db/models/procedure_run.model";
import type { Procedure } from "../db/tables/procedure.table";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { RUNS_TOPIC, notifyTopic } from "../realtime";
import { DATABASE_NAME } from "../types/constants";
import type { DataValue } from "../types/dataValue";
import { isString } from "../types/guards";
import {
  type GraphNode,
  parseGraph,
  type ProcedureGraph,
} from "../types/graph";
import type { LogEntry, RunKind } from "../types/runLog";
import {
  boundRunLog,
  scrubRunLog,
  scrubText,
  secretsOf,
  serializeTriggerPayload,
} from "./boundRunLog";
import { MANUAL_TRIGGER_ID } from "./builtins/triggers/manual";
import { stepName, stepNamesOf, summarizeTrigger } from "./describe";
import type { ExecutionResult } from "./executionResult";
import { run as executorRun } from "./executor";
import type { TemplateCache } from "./resolveSubgraph";
import { type CausingRun, causeOfRun } from "./runCause";

interface RunRecord {
  graph: ProcedureGraph;
  procedureId: string;
  procedureName: string;
  triggerNodeId: string;
  triggerPayload: DataValue;
  startedAt: Date;
  endedAt: Date;
  result: ExecutionResult;
  origin: RunOrigin;
  procedureVersion: number;
  causedBy?: ProcedureOrigin;
}

/** What asked for a run, beyond the trigger that seeds it. */
export interface RunOrigin {
  kind: RunKind;
  /** The run a `rerun` replays. */
  rerunOf?: string;
  /** The step of another run that starts this one, when one does. */
  startedBy?: CausingRun;
}

const TRIGGERED_RUN: RunOrigin = { kind: "run" };

/**
 * A step may have copied a credential the trigger received (a header, a
 * query parameter) into its inputs, output or message: none is stored.
 *
 * A test runs a draft: no saved version, and its graph is kept nowhere else.
 */
async function writeRun({
  graph,
  procedureId,
  procedureName,
  triggerNodeId,
  triggerPayload,
  startedAt,
  endedAt,
  result,
  origin,
  procedureVersion,
  causedBy,
}: RunRecord): Promise<string> {
  const secrets = secretsOf(triggerPayload);
  const row: Partial<ProcedureRun> = {
    procedureId,
    procedureName,
    startedAt,
    endedAt,
    status: result.status,
    errorMessage: isString(result.errorMessage)
      ? scrubText(result.errorMessage, secrets)
      : result.errorMessage,
    triggerNodeId,
    triggerPayload: serializeTriggerPayload(triggerPayload),
    logs: boundRunLog(scrubRunLog(result.logs, secrets)),
    kind: origin.kind,
    instanceId,
    stepNames: stepNamesOf(graph),
    contextRunId: result.runId,
  };
  if (origin.kind === "test") row.graphSnapshot = JSON.stringify(graph);
  else row.procedureVersion = procedureVersion;
  row.durationMs = endedAt.getTime() - startedAt.getTime();
  const trigger = graph.nodes.find((n) => n.id === triggerNodeId);
  if (trigger) {
    row.triggerSummary = summarizeTrigger(trigger);
    row.triggerType = row.triggerSummary.typeId;
  }
  if (result.failedNodeId) {
    row.failedNodeId = result.failedNodeId;
    row.failedStep = stepName(graph, result.failedNodeId);
  }
  if (origin.rerunOf) row.rerunOf = origin.rerunOf;
  if (causedBy) {
    row.causedBy = { procedureId: causedBy.procedureId, runId: causedBy.runId };
  }
  const runId = await insertRun(row);
  notifyTopic(RUNS_TOPIC, "run", { runId, procedureId });
  return runId;
}

/**
 * Store a run. A run the database refuses (a document over its size limit)
 * is stored again with its log replaced by a notice, so it still shows up
 * with its outcome.
 */
async function insertRun(row: Partial<ProcedureRun>): Promise<string> {
  const runModel = GetModel(ProcedureRunModel, DATABASE_NAME);
  try {
    return (await runModel.insert(row))[0] ?? "";
  } catch (err) {
    Logging.Error("[dms-automation] could not store a run in full:", err);
    const rootFire = row.logs?.fires.find((f) => f.parentFireId === null);
    const notice: LogEntry = {
      fireId: rootFire?.id ?? "",
      ts: 0,
      seq: 0,
      level: "warn",
      source: "exec",
      message: `log not stored: ${err instanceof Error ? err.message : String(err)}`,
    };
    const { graphSnapshot: _snapshot, ...rest } = row;
    const ids = await runModel.insert({
      ...rest,
      logs: {
        fires: rootFire ? [rootFire] : [],
        entries: [notice],
        truncated: row.logs?.entries.length ?? 0,
      },
    });
    return ids[0] ?? "";
  }
}

/** Where a run starts: the trigger node it fires from and what it hands in. */
export interface RunStart {
  triggerNodeId: string;
  payload: DataValue;
}

/**
 * Run a graph from one of its triggers and store the run; returns its id. What
 * the triggers, Run now, Re-run and Test run share. A test tries a draft: the
 * actions that can simulate do.
 *
 * A run started by a step of another run (`origin.startedBy`) is stored as
 * caused by that run.
 *
 * @throws {LoopStopped} when that run's chain already ran the procedure too
 * often (see `causeOfRun`); nothing is run nor stored.
 */
export async function executeProcedure(
  procedure: Procedure,
  graph: ProcedureGraph,
  { triggerNodeId, payload }: RunStart,
  templates: TemplateCache,
  origin: RunOrigin = TRIGGERED_RUN,
): Promise<string> {
  const causedBy = causeOfRun(origin.startedBy, procedure);
  const procedureId = procedure._id;
  const startedAt = new Date();
  const result = await executorRun(graph, triggerNodeId, payload, {
    procedureId,
    procedureName: procedure.name,
    templateCache: templates,
    dryRun: origin.kind === "test",
    causedBy,
  });
  const endedAt = new Date();
  return await writeRun({
    graph,
    procedureId,
    procedureName: procedure.name,
    triggerNodeId,
    triggerPayload: payload,
    startedAt,
    endedAt,
    result,
    origin,
    procedureVersion: procedure.version,
    causedBy,
  });
}

/**
 * Why a run cannot start from `triggerNodeId`: it is not in the graph, or the
 * graph has no trigger at all.
 */
export function noTriggerToRun(
  triggerNodeId: string | undefined,
  owner: string,
): HTTPResult {
  return triggerNodeId
    ? new HTTPResult(404, {
        error: `trigger "${triggerNodeId}" is not in ${owner}`,
        message: "$dms_automation.api.triggerNotFound",
      })
    : new HTTPResult(400, {
        error: `${owner} has no trigger to run from`,
        message: "$dms_automation.api.noTriggerToRun",
      });
}

/** A trigger of the graph: the one named, else the manual one, else the first. */
export function findTriggerNode(
  graph: ProcedureGraph,
  triggerNodeId?: string,
): GraphNode | undefined {
  const triggers = graph.nodes.filter((n) => n.kind === "trigger");
  if (triggerNodeId) return triggers.find((n) => n.id === triggerNodeId);
  return triggers.find((n) => n.typeId === MANUAL_TRIGGER_ID) ?? triggers.at(0);
}

export async function loadProcedure(procedureId: string): Promise<Procedure> {
  const procedure = await GetModel(ProcedureModel, DATABASE_NAME).get(
    procedureId,
  );
  if (!procedure) {
    throw new HTTPResult(404, {
      error: `procedure "${procedureId}" not found`,
    });
  }
  return procedure;
}

export function parseStoredGraph(procedure: Procedure): ProcedureGraph {
  try {
    return parseGraph(procedure.graph);
  } catch {
    throw new HTTPResult(400, {
      error: `procedure "${procedure._id}" has an invalid graph`,
    });
  }
}
