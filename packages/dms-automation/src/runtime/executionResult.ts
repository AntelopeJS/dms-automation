import type { RunLog } from "../types/runLog";

export interface ExecutionResult {
  status: "ok" | "failed";
  /** The run's id as its steps saw it in `ExecutionCtx.runId`. */
  runId: string;
  errorMessage?: string;
  /** Node whose failure ended the run, when one did. */
  failedNodeId?: string;
  logs: RunLog;
}
