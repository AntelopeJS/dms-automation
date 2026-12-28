import { GetEventStream } from "@antelopejs/interface-event-store";
import { shownError } from "../../runtime/cutPayload";
import { ProcedureRun } from "../tables/procedure_run.table";

/** Trigger payloads held in memory at once. */
const PAYLOADS_PER_PAGE = 100;

/**
 * Shown for the error of a run deleted before its payload was read: nothing
 * tells any more which credentials the error quotes.
 */
const DELETED_RUN_ERROR = "[error hidden: this run has been deleted]";

/**
 * `runs`, read without their payloads, with their errors as the trace shows
 * them: without the credentials their payloads hold, those of a run stored
 * before the project marked a name as sensitive. A payload can be large, so
 * only those of the runs that failed are read.
 */
export async function withRedactedErrors<
  T extends Pick<ProcedureRun, "_id" | "errorMessage">,
>(runs: readonly T[]): Promise<T[]> {
  const failed = runs.filter((run) => run.errorMessage);
  const errors = new Map(failed.map((run) => [run._id, run.errorMessage]));
  const shown = new Map<string, string>();
  for (let i = 0; i < failed.length; i += PAYLOADS_PER_PAGE) {
    const any = failed
      .slice(i, i + PAYLOADS_PER_PAGE)
      .map(({ _id }) => ({ field: "_id", op: "eq", value: _id }) as const);
    const { events } = await GetEventStream(ProcedureRun).read({
      filter: [{ any }],
      limit: any.length,
      fields: ["triggerPayload"],
    });
    for (const { _id, triggerPayload } of events) {
      shown.set(_id, shownError(errors.get(_id) ?? "", triggerPayload));
    }
  }
  return runs.map((run) =>
    run.errorMessage
      ? { ...run, errorMessage: shown.get(run._id) ?? DELETED_RUN_ERROR }
      : run,
  );
}
