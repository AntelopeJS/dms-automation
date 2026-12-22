import { Logging } from "@antelopejs/interface-core/logging";
import { procedureRuns } from "../db/models/procedure_run.model";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { RUNS_TOPIC, notifyTopic } from "../realtime";
import type { LogEntry } from "../types/runLog";
import { holdRun, releaseRun } from "./recentRuns";

/** Pauses before a run the event store did not take is sent again. */
const RETRY_PAUSES_MS = [1000, 5000];

/** Pauses between the looks for a stored run, until reads return it. */
const READABLE_PAUSES_MS = [250, 750, 2000, 4000, 8000];

/** How long the module waits, as it stops, for the runs it is storing. */
const STOP_WAIT_MS = 5000;

const storing = new Set<Promise<void>>();

/** A pause that never keeps the process alive. */
async function pause(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

/** `run` with its log replaced by a notice, and without the draft it tested. */
function withoutLog(run: ProcedureRun, reason: string): ProcedureRun {
  const rootFire = run.logs?.fires.find((f) => f.parentFireId === null);
  const notice: LogEntry = {
    fireId: rootFire?.id ?? "",
    ts: 0,
    seq: 0,
    level: "warn",
    source: "exec",
    message: `log not stored: ${reason}`,
  };
  const { graphSnapshot: _snapshot, ...rest } = run;
  return {
    ...rest,
    logs: {
      fires: rootFire ? [rootFire] : [],
      entries: [notice],
      truncated: run.logs?.entries.length ?? 0,
    },
  };
}

/**
 * Send a run until the event store takes it: the same run each time, so it is
 * stored once. A run it keeps refusing (over the database's size limit) is
 * sent with its log replaced by a notice, so it still shows up with its
 * outcome.
 */
async function append(run: ProcedureRun): Promise<void> {
  for (const wait of RETRY_PAUSES_MS) {
    try {
      await procedureRuns.insert(run);
      return;
    } catch (err) {
      Logging.Warn("[dms-automation] a run was not stored, retrying:", err);
      await pause(wait);
    }
  }
  try {
    await procedureRuns.insert(run);
  } catch (err) {
    Logging.Error("[dms-automation] could not store a run in full:", err);
    const reason = err instanceof Error ? err.message : String(err);
    await procedureRuns.insert(withoutLog(run, reason));
  }
}

/**
 * Tell the pages that list runs once they can read this one: a page told
 * earlier would read its list again and not find it.
 */
async function announce(run: ProcedureRun): Promise<void> {
  try {
    for (const wait of READABLE_PAUSES_MS) {
      if (await procedureRuns.isReadable(run)) break;
      await pause(wait);
    }
  } catch (err) {
    Logging.Warn("[dms-automation] could not look for a stored run:", err);
  }
  const { _id: runId, procedureId } = run;
  releaseRun(runId);
  notifyTopic(RUNS_TOPIC, "run", { runId, procedureId });
}

/**
 * Store a finished run without making anyone wait for it: whoever started it
 * holds it already, and `findRun` finds it until reads return it.
 */
export function storeRun(run: ProcedureRun): void {
  holdRun(run);
  const stored = append(run)
    .then(
      () => void announce(run),
      (err: unknown) => {
        releaseRun(run._id);
        Logging.Error(`[dms-automation] lost the run ${run._id}:`, err);
      },
    )
    .finally(() => storing.delete(stored));
  storing.add(stored);
}

/** Resolves once the runs being stored are, or after a few seconds. */
export async function whenRunsStored(): Promise<void> {
  await Promise.race([Promise.allSettled(storing), pause(STOP_WAIT_MS)]);
}
