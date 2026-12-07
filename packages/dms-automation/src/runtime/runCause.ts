import { AsyncLocalStorage } from "node:async_hooks";
import { Logging } from "@antelopejs/interface-core/logging";
import {
  internal,
  type LogLevel,
  type ProcedureOrigin,
} from "@antelopejs/interface-dms-automation";
import { isPropertyBag, isString } from "../types/guards";

/**
 * How many runs of one procedure a chain of runs may hold: a procedure whose
 * steps fire triggers that run it again, itself or through other procedures,
 * runs this many times, then the run that would follow is not started.
 */
export const MAX_RUNS_PER_LOOP = 3;

/** The procedure run whose step started a run, stored on that run. */
export interface RunCause {
  procedureId: string;
  /** The causing run's `runId`, the one its steps see in their context. */
  runId: string;
}

/**
 * What starts a run: a step running now, which can log a refusal on itself, or
 * an origin a trigger handed back, which cannot.
 */
export type CausingRun = ProcedureOrigin & {
  /** Adds an entry to the run log of the step's run. */
  log?(level: LogLevel, message: string): void;
};

/**
 * A step of a procedure run while it executes: anything it calls, in any
 * module, runs in its async chain, a trigger's `emit` included.
 */
export interface RunningStep extends ProcedureOrigin {
  /** Adds an entry to the step's run log. */
  log(level: LogLevel, message: string): void;
}

/** A run refused because its procedure already ran too often in its chain. */
export class LoopStopped extends Error {}

const steps = new AsyncLocalStorage<RunningStep>();

/**
 * Runs `execute` as `step`: what it starts in its async chain sees it, and
 * any module reads its origin, without `log`, through `GetProcedureOrigin`.
 */
export function runAsStep<T>(step: RunningStep, execute: () => T): T {
  const { procedureId, procedureName, runId, chain } = step;
  return steps.run(step, () =>
    internal.RunAsProcedureOrigin(
      { procedureId, procedureName, runId, chain },
      execute,
    ),
  );
}

/** The step executing in this async chain, if any. */
export function runningStep(): RunningStep | undefined {
  return steps.getStore();
}

/** The procedure a run would execute. */
interface StartedProcedure {
  _id: string;
  name: string;
}

/**
 * The run an `emit` is caused by: the origin its trigger handed back, else the
 * step running in this async chain, if any. An origin that is not one (it
 * crossed a module boundary, and may come from persisted JSON) is logged and
 * ignored.
 */
export function causingRunOf(
  handedBack: ProcedureOrigin | undefined,
): CausingRun | undefined {
  if (handedBack === undefined) return runningStep();
  if (!isProcedureOrigin(handedBack)) {
    Logging.Warn(
      "[dms-automation] a trigger handed back an origin that is not a procedure origin; ignored",
    );
    return runningStep();
  }
  return {
    procedureId: handedBack.procedureId,
    procedureName: handedBack.procedureName ?? handedBack.procedureId,
    runId: handedBack.runId,
    chain: [...handedBack.chain],
  };
}

/**
 * Whether what a module handed back is a procedure origin: it crossed a module
 * boundary and may come from persisted JSON, so every field is checked.
 */
function isProcedureOrigin(value: Partial<ProcedureOrigin>): boolean {
  return (
    isPropertyBag(value) &&
    isString(value.procedureId) &&
    (value.procedureName === undefined || isString(value.procedureName)) &&
    isString(value.runId) &&
    Array.isArray(value.chain) &&
    value.chain.every(isString)
  );
}

/**
 * What causes a run of `procedure` that `starter` starts, or nothing when
 * nothing starts it.
 *
 * @throws {LoopStopped} when the chain already holds
 * {@link MAX_RUNS_PER_LOOP} runs of `procedure`; the refusal is logged on the
 * starting step first, when it can log.
 */
export function causeOfRun(
  starter: CausingRun | undefined,
  procedure: StartedProcedure,
): ProcedureOrigin | undefined {
  if (!starter) return undefined;
  const causes = [...starter.chain, starter.procedureId];
  const runs = causes.filter((id) => id === procedure._id).length;
  if (runs >= MAX_RUNS_PER_LOOP) {
    const chain = [...causes, procedure._id].join(" → ");
    const message = `loop stopped: "${procedure.name}" (${procedure._id}) was not started, it already ran ${runs} times in this chain of runs (${chain})`;
    starter.log?.("warn", message);
    Logging.Warn(`[dms-automation] ${message}`);
    throw new LoopStopped(message);
  }
  return {
    procedureId: starter.procedureId,
    procedureName: starter.procedureName,
    runId: starter.runId,
    chain: starter.chain,
  };
}
