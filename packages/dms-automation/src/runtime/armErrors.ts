import { GetModel } from "@antelopejs/interface-database-decorators";
import {
  ProcedureModel,
  type ProcedureRow,
} from "../db/models/procedure.model";
import type { Procedure } from "../db/tables/procedure.table";
import { DATABASE_NAME } from "../types/constants";
import { type GraphNode, isFields, type ProcedureGraph } from "../types/graph";
import { isNumber, isString } from "../types/guards";
import { registry } from "./registry";
import { key } from "./triggerHandles";
import { isTriggerTypeDisabled } from "./typeSwitches";
import type { ConfigProblem } from "./validate";

/** A refusal to arm a trigger, worded like a graph problem. */
export class TriggerArmError extends Error {
  readonly problem: ConfigProblem;

  constructor(problem: ConfigProblem) {
    super(problem.message);
    this.problem = problem;
  }
}

function isArmError(value: unknown): value is ConfigProblem {
  if (!isFields(value)) return false;
  const { code, params, message } = value;
  return (
    isString(code) &&
    isString(message) &&
    isFields(params) &&
    Object.values(params).every((p) => isString(p) || isNumber(p))
  );
}

function isArmErrors(value: unknown): value is Record<string, ConfigProblem> {
  return isFields(value) && Object.values(value).every(isArmError);
}

/** The arm errors stored on a procedure, by trigger node id. */
function readArmErrors(procedure: ProcedureRow): Record<string, ConfigProblem> {
  if (!procedure.armErrors) return {};
  try {
    const parsed: unknown = JSON.parse(procedure.armErrors);
    return isArmErrors(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** An enabled procedure, its graph read. */
export interface EnabledProcedure {
  procedure: Procedure;
  graph: ProcedureGraph;
}

/**
 * The stored error of a trigger this instance does not arm: the word of the
 * instance that does. None once its type is turned off, as nothing arms it, or
 * once a type said to be missing is registered: a follower may have written
 * that before it learned the type is the leader's to arm.
 */
function keptError(
  { id, typeId = "" }: GraphNode,
  stored: Record<string, ConfigProblem>,
): ConfigProblem | undefined {
  const error = Object.hasOwn(stored, id) ? stored[id] : undefined;
  const isRegistered = registry.getTrigger(typeId) !== undefined;
  const isOver = error?.code === "unknownType" && isRegistered;
  return isOver || isTriggerTypeDisabled(typeId) ? undefined : error;
}

/**
 * Write on each enabled procedure why its triggers failed to arm (`errors`, by
 * trigger key), when that changed. Only the triggers this instance arms, the
 * keys of `armed`, take its word: a follower leaves the leader's on a singleton
 * trigger alone. Entries for removed triggers go.
 */
export async function storeArmErrors(
  enabled: readonly EnabledProcedure[],
  armed: ReadonlyMap<string, unknown>,
  errors: ReadonlyMap<string, ConfigProblem>,
): Promise<void> {
  const model = GetModel(ProcedureModel, DATABASE_NAME);
  for (const { procedure, graph } of enabled) {
    const stored = readArmErrors(procedure);
    const next = new Map<string, ConfigProblem>();
    for (const node of graph.nodes) {
      if (node.kind !== "trigger") continue;
      const k = key(procedure._id, node.id);
      const error = armed.has(k) ? errors.get(k) : keptError(node, stored);
      if (error) next.set(node.id, error);
    }
    const written =
      next.size > 0 ? JSON.stringify(Object.fromEntries(next)) : "";
    if (written !== (procedure.armErrors ?? "")) {
      await model.update(procedure._id, { armErrors: written });
    }
  }
}

/**
 * Why a trigger of an enabled procedure is not armed, or undefined when all
 * of them are (or the procedure is paused: nothing has to be armed). Read
 * from the procedure, so every instance of a cluster tells the same.
 */
export function armErrorOf(procedure: ProcedureRow): ConfigProblem | undefined {
  if (!procedure.enabled) return undefined;
  return Object.values(readArmErrors(procedure))[0];
}
