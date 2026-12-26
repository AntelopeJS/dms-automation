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
  T extends Pick<ProcedureRun, "_id" | "startedAt" | "errorMessage">,
>(runs: readonly T[]): Promise<T[]> {
  const failed = runs.filter((run) => run.errorMessage);
  const secrets = new Map<string, string[]>();
  if (failed.length > 0) {
    const dates = failed.map((run) => run.startedAt.getTime());
    for await (const page of GetEventStream(ProcedureRun).export({
      from: new Date(Math.min(...dates)),
      to: new Date(Math.max(...dates) + 1),
      filter: [{ field: "_id", op: "in", value: failed.map((r) => r._id) }],
      fields: ["triggerPayload"],
      pageSize: PAYLOADS_PER_PAGE,
    })) {
      for (const { _id, triggerPayload } of page) {
        secrets.set(_id, storedSecretsOf(triggerPayload));
      }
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
