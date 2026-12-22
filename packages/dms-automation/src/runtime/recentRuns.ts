import * as bus from "../cluster/bus";
import { mentionOf, procedureRuns } from "../db/models/procedure_run.model";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { sharedRunSchema } from "./sharedRun";

/** How long the other instances find a run before the event store returns it. */
const SHARED_MS = 60_000;

/** The runs that ended here and that the event store does not return yet. */
const held = new Map<string, ProcedureRun>();

/** Find this run by its id until {@link releaseRun}. */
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
 * redis mode, any of them may serve the page that opens it next.
 */
export async function shareRun(run: ProcedureRun): Promise<void> {
  await bus.share(sharedKey(run._id), JSON.stringify(run), SHARED_MS);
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

/** Forget the runs that name one of `identifiers`. */
export function forgetMentioning(identifiers: readonly string[]): void {
  const isMentioned = mentionOf(identifiers);
  if (!isMentioned) return;
  for (const [id, run] of held) if (isMentioned(run)) held.delete(id);
}
