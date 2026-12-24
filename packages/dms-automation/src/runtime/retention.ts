import type { EventRetention } from "@antelopejs/interface-event-store";
import { MS_PER_DAY } from "../types/constants";

/** How long runs are kept unless the project says otherwise. */
export const DEFAULT_RETENTION_DAYS = 30;

let keptDays = DEFAULT_RETENTION_DAYS;

/**
 * Record how long the project keeps runs (`runs.retentionDays`), as soon as
 * the module is constructed: the run history says it.
 */
export function configureRetention(retentionDays: number | undefined): void {
  keptDays = retentionDays ?? DEFAULT_RETENTION_DAYS;
}

/** Days runs are kept; `0` keeps every run. */
export function runsKeptDays(): number {
  return keptDays;
}

/** What the event store reads each time it deletes the runs past retention. */
export function runRetention(): EventRetention {
  return keptDays > 0 ? { days: keptDays } : "forever";
}

/** Runs started before this date are past retention. */
export function retentionCutoff(retentionDays: number, now: Date): Date {
  return new Date(now.getTime() - retentionDays * MS_PER_DAY);
}
