import { procedureRuns } from "../db/models/procedure_run.model";

/**
 * How long one look through the stored errors is good for. A run is stored
 * without the credentials the project names, so only an instance that still
 * runs with an older `runs.sensitiveNames` adds one.
 */
const GOOD_FOR_MS = 10 * 60_000;

let last: { at: number; secrets: Promise<string[]> } | undefined;

/**
 * The credentials the stored errors quote in clear: those of runs stored
 * before the project marked their name as sensitive (`runs.sensitiveNames`).
 */
export async function secretsInErrors(): Promise<string[]> {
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
