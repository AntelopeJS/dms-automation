import { AsyncLocalStorage } from "node:async_hooks";
import { Logging } from "@antelopejs/interface-core/logging";
import type { LogLevel } from "@antelopejs/interface-dms-automation";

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

/** A run that causes another, and the chain of runs it ends. */
export interface CausingRun extends RunCause {
  /**
   * The procedures of the chain of runs that led to this run, the run that
   * started the chain first and this one last.
   */
  chain: readonly string[];
}

/**
 * A step of a procedure run while it executes: anything it calls, in any
 * module, runs in its async chain, a trigger's `emit` included.
 */
export interface RunningStep extends CausingRun {
  /** Adds an entry to the step's run log. */
  log(level: LogLevel, message: string): void;
}

/** A run refused because its procedure already ran too often in its chain. */
export class LoopStopped extends Error {}

const steps = new AsyncLocalStorage<RunningStep>();

/** Runs `execute` as `step`: what it starts in its async chain sees it. */
export function runAsStep<T>(step: RunningStep, execute: () => T): T {
  return steps.run(step, execute);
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
 * What causes a run of `procedure` that `step` starts, or nothing when no
 * step starts it.
 *
 * @throws {LoopStopped} when the chain already holds
 * {@link MAX_RUNS_PER_LOOP} runs of `procedure`; the refusal is logged on the
 * step first.
 */
export function causeOfRun(
  step: RunningStep | undefined,
  procedure: StartedProcedure,
): CausingRun | undefined {
  if (!step) return undefined;
  const runs = step.chain.filter((id) => id === procedure._id).length;
  if (runs >= MAX_RUNS_PER_LOOP) {
    const chain = [...step.chain, procedure._id].join(" → ");
    const message = `loop stopped: "${procedure.name}" (${procedure._id}) was not started, it already ran ${runs} times in this chain of runs (${chain})`;
    step.log("warn", message);
    Logging.Warn(`[dms-automation] ${message}`);
    throw new LoopStopped(message);
  }
  return {
    procedureId: step.procedureId,
    runId: step.runId,
    chain: step.chain,
  };
}
