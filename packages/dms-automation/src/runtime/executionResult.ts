import type { RunLog } from "../types/runLog";

export interface ExecutionResult {
  status: "ok" | "failed";
  /** The run's id as its steps saw it in `ExecutionCtx.runId`. */
  runId: string;
  errorMessage?: string;
  /** Node whose failure ended the run, when one did. */
  failedNodeId?: string;
  logs: RunLog;
  /** The credentials found in the headers its steps sent and received. */
  credentials: ReadonlySet<string>;
}

/** What a run accumulates while it executes: its id and its log. */
interface RunningLog extends RunLog {
  runId: string;
  credentials: ReadonlySet<string>;
}

/** The log of a run: the fires and entries it accumulated. */
export function toRunLog({ fires, entries }: RunLog): RunLog {
  return { fires, entries };
}

/** The result of a run that ended on `errorMessage`. */
export function failedResult(
  errorMessage: string,
  run: RunningLog,
): ExecutionResult {
  return {
    status: "failed",
    errorMessage,
    runId: run.runId,
    logs: toRunLog(run),
    credentials: run.credentials,
  };
}
