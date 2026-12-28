import { Logging } from "@antelopejs/interface-core/logging";
import { procedureRuns } from "../db/models/procedure_run.model";
import { mentionOf } from "../db/models/run_mentions";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { RUNS_TOPIC, notifyTopic } from "../realtime";
import type { LogEntry } from "../types/runLog";
import { forgetMentioning, holdRun, releaseRun } from "./recentRuns";

/** Pauses before a run the event store did not take is sent again. */
const RETRY_PAUSES_MS = [1000, 5000];

/** Pauses between the looks for a stored run, until reads return it. */
const READABLE_PAUSES_MS = [250, 750, 2000, 4000, 8000];

/** How long the module waits, as it stops, for its runs to end and be stored. */
const STOP_WAIT_MS = 5000;

/** One promise per run that executes or is being stored. */
const unfinished = new Set<Promise<void>>();

/** Whether a run names a member deleted while some run was in progress. */
const namesDeleted = new Set<(run: ProcedureRun) => boolean>();

/** Aborted as the module stops: no page is left to tell about a run. */
let running = new AbortController();

/** Makes the module's stop wait until the returned function is called. */
export function holdStop(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  unfinished.add(promise);
  return () => {
    unfinished.delete(promise);
    resolve();
  };
}

/**
 * Forgets the runs that just ended and name one of `identifiers` (a deleted
 * member's id and email), and stores no other, until every run in progress now
 * has ended, however long it takes.
 */
export async function dropRunsMentioning(
  identifiers: readonly string[],
): Promise<void> {
  const isMentioned = mentionOf(identifiers);
  if (!isMentioned) return;
  namesDeleted.add(isMentioned);
  void Promise.all(unfinished).then(() => namesDeleted.delete(isMentioned));
  await forgetMentioning(identifiers);
}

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
 * Send a run, with retries: the same run each time, so it is stored once. The
 * last try replaces its log with a notice, as a run over the database's size
 * limit still has to show its outcome, and throws when that fails too.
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
async function announce(
  run: ProcedureRun,
  stopped: AbortSignal,
): Promise<void> {
  try {
    for (const wait of READABLE_PAUSES_MS) {
      if (stopped.aborted || (await procedureRuns.isReadable(run))) break;
      await pause(wait);
    }
  } catch (err) {
    Logging.Warn("[dms-automation] could not look for a stored run:", err);
  }
  const { _id: runId, procedureId } = run;
  releaseRun(runId);
  if (stopped.aborted) return;
  notifyTopic(RUNS_TOPIC, "run", { runId, procedureId });
}

/**
 * Store a finished run without making anyone wait for it: whoever started it
 * holds it already, and `findRun` finds it until reads return it. A run that
 * names a member deleted meanwhile is dropped (see `dropRunsMentioning`).
 */
export function storeRun(run: ProcedureRun): void {
  if ([...namesDeleted].some((isMentioned) => isMentioned(run))) return;
  holdRun(run);
  const { signal } = running;
  const letStop = holdStop();
  void append(run)
    .then(
      () => void announce(run, signal),
      (err: unknown) => {
        releaseRun(run._id);
        Logging.Error(`[dms-automation] lost the run ${run._id}:`, err);
      },
    )
    .finally(letStop);
}

/** Resolves once no run executes nor is being stored. */
async function allStored(): Promise<void> {
  while (unfinished.size > 0) await Promise.all(unfinished);
}

/**
 * Waits, as the module stops, for its runs to end and be stored, a few seconds
 * at most. The next wait of the same stop leaves out the runs that took longer.
 */
export async function whenRunsStored(): Promise<void> {
  await Promise.race([allStored(), pause(STOP_WAIT_MS)]);
  unfinished.clear();
}

/** From now on, no page is told about the runs stored so far. */
export function stopAnnouncing(): void {
  running.abort();
  running = new AbortController();
}
