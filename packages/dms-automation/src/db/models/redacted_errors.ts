import { GetEventStream } from "@antelopejs/interface-event-store";
import { scrubText, storedSecretsOf } from "../../runtime/boundRunLog";
import { ProcedureRun } from "../tables/procedure_run.table";

/** Trigger payloads held in memory at once. */
const PAYLOADS_PER_PAGE = 100;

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
  const secrets = new Map<string, string[]>();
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
      secrets.set(_id, storedSecretsOf(triggerPayload));
    }
  }
  return runs.map((run) =>
    run.errorMessage
      ? {
          ...run,
          errorMessage: scrubText(run.errorMessage, secrets.get(run._id) ?? []),
        }
      : run,
  );
}
