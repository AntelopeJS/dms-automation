import { Logging } from "@antelopejs/interface-core/logging";
import { GetModel } from "@antelopejs/interface-database-decorators";
import type { UserDeletedHookPayload } from "@antelopejs/interface-dms";
import { Hook, RegisterHook, UnregisterHook } from "@antelopejs/interface-dms";
import * as bus from "../cluster/bus";
import { ProcedureModel } from "../db/models/procedure.model";
import { procedureRuns } from "../db/models/procedure_run.model";
import { DATABASE_NAME, MS_PER_DAY } from "../types/constants";
import { forgetMentioning } from "./recentRuns";
import { dropRunsMentioning } from "./runStore";

/**
 * How long after a deletion the runs are read again: one that ended just before
 * it was not readable yet.
 */
const SECOND_LOOK_MS = 60_000;

/** How long before a deletion a run the first look missed may have started. */
const LONGEST_RUN_MS = MS_PER_DAY;

/**
 * Delete the runs that name a deleted member (their id or email in the trigger
 * payload, error message or log), and forget that they paused a procedure, so
 * no personal data of theirs outlives the account. A run still in progress, on
 * any instance, is dropped when it ends.
 */
async function eraseDeletedUser({
  userId,
  email,
}: UserDeletedHookPayload): Promise<void> {
  const identifiers = [userId, email];
  dropRunsMentioning(identifiers);
  forgetMentioning(identifiers);
  await bus.publish({ kind: "member-deleted", identifiers });
  const erased = await procedureRuns.eraseMentioning(identifiers);
  eraseLateRuns(identifiers);
  const unpaused = await GetModel(ProcedureModel, DATABASE_NAME).forgetPauser(
    userId,
  );
  if (erased > 0 || unpaused > 0) {
    Logging.Info(
      `[dms-automation] erased ${erased} runs of a deleted member and forgot who paused ${unpaused} procedures`,
    );
  }
}

/** Erase the runs that were being stored during the first look. */
function eraseLateRuns(identifiers: readonly string[]): void {
  const from = new Date(Date.now() - LONGEST_RUN_MS);
  setTimeout(() => {
    procedureRuns.eraseMentioning(identifiers, from).catch((err: unknown) => {
      Logging.Error(
        "[dms-automation] could not look again for the runs of a deleted member:",
        err,
      );
    });
  }, SECOND_LOOK_MS).unref();
}

/** Erase a member's runs and pauses when the DMS deletes their account. */
export function startUserErasure(): void {
  stopUserErasure();
  RegisterHook(Hook.USER_DELETED, eraseDeletedUser);
}

export function stopUserErasure(): void {
  UnregisterHook(Hook.USER_DELETED, eraseDeletedUser);
}
