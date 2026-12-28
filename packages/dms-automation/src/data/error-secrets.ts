import {
  type ErrorSecrets,
  procedureRuns,
} from "../db/models/procedure_run.model";

/**
 * How long one look through the stored errors is good for. A run is stored
 * without the credentials the project names, so only an instance that still
 * runs with an older `runs.sensitiveNames` adds one.
 */
const GOOD_FOR_MS = 10 * 60_000;

let last: { at: number; secrets: Promise<ErrorSecrets> } | undefined;

/** `procedureRuns.secretsInErrors`, looked up again after {@link GOOD_FOR_MS}. */
export async function secretsInErrors(): Promise<ErrorSecrets> {
  if (last && Date.now() - last.at < GOOD_FOR_MS) return await last.secrets;
  const look = { at: Date.now(), secrets: procedureRuns.secretsInErrors() };
  last = look;
  try {
    return await look.secrets;
  } catch (err) {
    if (last === look) last = undefined;
    throw err;
  }
}
