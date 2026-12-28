import {
  type EventDirection,
  GetEventStream,
} from "@antelopejs/interface-event-store";
import { ProcedureRun } from "../tables/procedure_run.table";
import type { ListedField, RunRow, RunsMatch } from "./procedure_run.model";

/**
 * Every run the match selects, by date, in pages of `pageSize`. Each page goes
 * on from the last run of the one before, so a run stored or deleted meanwhile
 * neither repeats nor hides another.
 */
export function runPagesByDate(
  match: RunsMatch,
  direction: EventDirection,
  fields: readonly ListedField[],
  pageSize: number,
): AsyncIterable<RunRow[]> {
  return GetEventStream(ProcedureRun).export({
    ...match,
    direction,
    fields,
    pageSize,
  });
}
