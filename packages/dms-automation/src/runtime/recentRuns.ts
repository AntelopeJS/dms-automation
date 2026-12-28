import { GetEventStream } from "@antelopejs/interface-event-store";
import * as bus from "../cluster/bus";
import {
  procedureRuns,
  type RunSummary,
} from "../db/models/procedure_run.model";
import { mentionOf } from "../db/models/run_mentions";
import { ProcedureRun } from "../db/tables/procedure_run.table";
import { sharedRunSchema } from "./sharedRun";

/** How long a shared run is kept for the other instances. */
const SHARED_MS = 60_000;

/** The runs that ended here and that the event store does not return yet. */
const held = new Map<string, ProcedureRun>();

/** The ids of the runs this instance shared, while their copies are kept. */
const sharedIds = new Set<string>();

/** Keep a run findable until {@link releaseRun}. */
export function holdRun(run: ProcedureRun): void {
  held.set(run._id, run);
}

export function releaseRun(id: string): void {
  held.delete(id);
}

function sharedKey(runId: string): string {
  return `dms-automation:run:${runId}`;
}

/**
 * Let the other instances find a run that a route just started and ended: in
 * redis mode, any of them may serve the page that opens it next. A run that is
 * not held is not shared: the event store returns it, or it names a member
 * deleted while it ran.
 */
export async function shareRun(run: ProcedureRun): Promise<void> {
  if (!held.has(run._id)) return;
  sharedIds.add(run._id);
  await bus.share(sharedKey(run._id), JSON.stringify(run), SHARED_MS);
  setTimeout(() => sharedIds.delete(run._id), SHARED_MS).unref();
}

async function sharedRun(id: string): Promise<ProcedureRun | undefined> {
  const text = await bus.shared(sharedKey(id));
  return text === undefined
    ? undefined
    : sharedRunSchema.safeParse(JSON.parse(text)).data;
}

/** A run by its id, stored or just ended. */
export async function findRun(id: string): Promise<ProcedureRun | undefined> {
  return held.get(id) ?? (await procedureRuns.get(id)) ?? (await sharedRun(id));
}

/** The newest production run of a procedure started before `before`, stored or just ended. */
async function newestProductionRun(
  procedureId: string,
  before: Date,
): Promise<RunSummary | undefined> {
  const stored = await procedureRuns.newest(procedureId, {
    tests: false,
    before,
  });
  return [...held.values()]
    .filter(
      (run) =>
        run.procedureId === procedureId &&
        run.kind !== "test" &&
        run.startedAt < before,
    )
    .reduce<RunSummary | undefined>(
      (newest, run) =>
        newest && newest.startedAt >= run.startedAt ? newest : run,
      stored,
    );
}

type TriggeredRun = Pick<ProcedureRun, "_id" | "startedAt" | "triggerNodeId">;

/**
 * The newest production runs of a procedure started at `last` or before,
 * stored or just ended, newest first, at most `count`.
 */
async function productionRunsUpTo(
  procedureId: string,
  last: Date,
  count: number,
): Promise<TriggeredRun[]> {
  const ended = [...held.values()].filter(
    (run) =>
      run.procedureId === procedureId &&
      run.kind !== "test" &&
      run.startedAt <= last,
  );
  const { events } = await GetEventStream(ProcedureRun).read({
    to: new Date(last.getTime() + 1),
    filter: [
      { field: "procedureId", op: "eq", value: procedureId },
      { field: "kind", op: "ne", value: "test" },
    ],
    limit: count,
    fields: ["startedAt", "triggerNodeId"],
  });
  const runs = new Map([...events, ...ended].map((run) => [run._id, run]));
  return [...runs.values()]
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
    .slice(0, count);
}

/**
 * The last production runs of a procedure, stored or just ended, newest first,
 * at most `count`. The newest is read alone, the others at once when the
 * caller goes past it.
 */
export async function* lastProductionRuns(
  procedureId: string,
  count: number,
): AsyncGenerator<TriggeredRun> {
  const newest = await newestProductionRun(procedureId, new Date());
  if (!newest) return;
  yield newest;
  const runs = await productionRunsUpTo(procedureId, newest.startedAt, count);
  yield* runs.filter((run) => run._id !== newest._id);
}

/** The id of the run whose steps saw `contextRunId`, stored or just ended. */
export async function runIdSeenAs(
  contextRunId: string,
): Promise<string | undefined> {
  const ended = [...held.values()].find(
    (run) => run.contextRunId === contextRunId,
  );
  return (ended ?? (await procedureRuns.findByContextRunId(contextRunId)))?._id;
}

/**
 * Forget the runs naming one of `identifiers` that are held here, and delete
 * the copies this instance shared of such runs. Each instance deletes its own.
 */
export async function forgetMentioning(
  identifiers: readonly string[],
): Promise<void> {
  const isMentioned = mentionOf(identifiers);
  if (!isMentioned) return;
  for (const [id, run] of held) if (isMentioned(run)) held.delete(id);
  await Promise.all(
    [...sharedIds].map(async (id) => {
      const run = await sharedRun(id);
      if (run && isMentioned(run)) await bus.unshare(sharedKey(id));
    }),
  );
}
