import { Logging } from "@antelopejs/interface-core/logging";
import { GetModel } from "@antelopejs/interface-database-decorators";
import type { UserDeletedHookPayload } from "@antelopejs/interface-dms";
import { Hook, RegisterHook, UnregisterHook } from "@antelopejs/interface-dms";
import { ProcedureModel } from "../db/models/procedure.model";
import { ProcedureRunModel } from "../db/models/procedure_run.model";
import { DATABASE_NAME } from "../types/constants";

/**
 * Delete the runs that name a deleted member (their id or email in the trigger
 * payload, error message or log), and forget that they paused a procedure, so
 * no personal data of theirs outlives the account.
 */
async function eraseDeletedUser({
  userId,
  email,
}: UserDeletedHookPayload): Promise<void> {
  const erased = await GetModel(
    ProcedureRunModel,
    DATABASE_NAME,
  ).eraseMentioning([userId, email]);
  const unpaused = await GetModel(ProcedureModel, DATABASE_NAME).forgetPauser(
    userId,
    email,
  );
  if (erased > 0 || unpaused > 0) {
    Logging.Info(
      `[dms-automation] erased ${erased} runs of a deleted member and forgot them as the pauser of ${unpaused} procedures`,
    );
  }
}

/** Erase a member's runs and pauses when the DMS deletes their account. */
export function startUserErasure(): void {
  stopUserErasure();
  RegisterHook(Hook.USER_DELETED, eraseDeletedUser);
}

export function stopUserErasure(): void {
  UnregisterHook(Hook.USER_DELETED, eraseDeletedUser);
}
