import type { ProcedureRunStatus } from "@antelopejs/interface-dms-automation";
import {
  EventField,
  Filterable,
  ProjectEvent,
  RegisterEventStream,
  TimeField,
} from "@antelopejs/interface-event-store";
import { runRetention } from "../../runtime/retention";
import { DATABASE_NAME, SCHEMA_NAME } from "../../types/constants";
import type { StepName, TriggerSummary } from "../../runtime/describe";
import type { RunCause } from "../../runtime/runCause";
import type { RunKind, RunLog } from "../../types/runLog";

export const procedureRunsTableName = "procedure_runs";

/**
 * A finished run, appended once to the project's event store. `storedIn` names
 * the table that held the runs before they moved there.
 */
@RegisterEventStream(procedureRunsTableName, {
  retention: runRetention,
  storedIn: { schema: SCHEMA_NAME, instance: DATABASE_NAME },
})
export class ProcedureRun extends ProjectEvent {
  @Filterable()
  @EventField("string")
  declare procedureId: string;

  @TimeField()
  declare startedAt: Date;

  /**
   * The procedure's name when it ran. A run shows its procedure's name now, and
   * this one only once the procedure is gone (see `proceduresNow`).
   */
  @EventField("string")
  declare procedureName: string;

  @EventField("date")
  declare endedAt?: Date;

  @Filterable()
  @EventField("string")
  declare status: ProcedureRunStatus;

  /** Of any length, so it is searched without an index. */
  @Filterable({ index: false })
  @EventField("string")
  declare errorMessage?: string;

  @EventField("string")
  declare triggerNodeId: string;

  /** JSON stringified trigger payload */
  @EventField("string")
  declare triggerPayload: string;

  @EventField("json")
  declare logs?: RunLog;

  /** What started the run. */
  @Filterable()
  @EventField("string")
  declare kind: RunKind;

  /** Run whose payload a `rerun` replayed. */
  @EventField("string")
  declare rerunOf?: string;

  /** The procedure run whose step started this one, when a step did. */
  @EventField("json")
  declare causedBy?: RunCause;

  /**
   * The run's id as its steps saw it (`ExecutionCtx.runId`), the one a run it
   * caused names in `causedBy.runId`. The stored `_id` is the database's.
   * Absent on runs stored before it existed.
   */
  @Filterable()
  @EventField("string")
  declare contextRunId?: string;

  /** Node whose failure ended a failed run. */
  @EventField("string")
  declare failedNodeId?: string;

  /** Instance that executed the run. */
  @EventField("string")
  declare instanceId?: string;

  /** `endedAt - startedAt`, stored so the list sorts and draws it. */
  @Filterable()
  @EventField("number")
  declare durationMs: number;

  /** Type id of the trigger that started the run. */
  @Filterable()
  @EventField("string")
  declare triggerType?: string;

  /** The trigger as it was when the run started (type, method, path, cron). */
  @Filterable()
  @EventField("json")
  declare triggerSummary?: TriggerSummary;

  /** The failing step as it was named when the run failed. */
  @Filterable()
  @EventField("json")
  declare failedStep?: StepName;

  /** Procedure version the run executed; absent on a test run (a draft). */
  @Filterable()
  @EventField("number")
  declare procedureVersion?: number;

  /**
   * Written by the releases that kept the runs in a table, never now: the
   * procedure's version at its last save. Out of date as soon as the procedure
   * is saved again, so nothing shows it.
   */
  @EventField("number")
  declare procedureCurrentVersion?: number;

  /**
   * The name of each step of the graph that ran, by the id the log uses: the
   * trace names its steps from it once the procedure has changed or is gone.
   */
  @EventField("json")
  declare stepNames: Record<string, StepName>;

  /**
   * JSON of the graph a test run executed: a draft, kept nowhere else. Its
   * trace draws it, and re-running the test runs it again.
   */
  @EventField("string")
  declare graphSnapshot?: string;
}
