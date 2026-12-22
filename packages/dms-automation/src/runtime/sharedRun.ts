import { z } from "zod";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { type DataValue, isDataValue } from "../types/dataValue";

const fireSchema = z.object({
  id: z.string(),
  parentFireId: z.string().nullable(),
  sourceNodeId: z.string(),
  port: z.string().nullable(),
  ts: z.number(),
  seq: z.number(),
  iteration: z.number().optional(),
  closedAt: z.number().optional(),
});

const entrySchema = z.object({
  fireId: z.string(),
  ts: z.number(),
  seq: z.number(),
  level: z.enum(["info", "warn", "error"]),
  source: z.enum(["log", "exec"]),
  nodeId: z.string().optional(),
  nodeKind: z.string().optional(),
  message: z.string(),
  value: z.custom<DataValue>(isDataValue).optional(),
});

const stepNameSchema = z.object({
  nodeId: z.string(),
  label: z.string().optional(),
  typeName: z.string().optional(),
  kind: z.string().optional(),
});

const triggerSummarySchema = z.object({
  nodeId: z.string(),
  typeId: z.string(),
  typeName: z.string(),
  method: z.string().optional(),
  path: z.string().optional(),
  cron: z.string().optional(),
  timeZone: z.string().optional(),
});

/** A run as one instance hands it to another, in JSON. */
export const sharedRunSchema: z.ZodType<ProcedureRun> = z.object({
  _id: z.string(),
  procedureId: z.string(),
  procedureName: z.string(),
  startedAt: z.coerce.date(),
  endedAt: z.coerce.date().optional(),
  status: z.enum(["ok", "failed"]),
  errorMessage: z.string().optional(),
  triggerNodeId: z.string(),
  triggerPayload: z.string(),
  logs: z
    .object({
      fires: z.array(fireSchema),
      entries: z.array(entrySchema),
      truncated: z.number().optional(),
    })
    .optional(),
  kind: z.enum(["run", "rerun", "test"]),
  rerunOf: z.string().optional(),
  causedBy: z.object({ procedureId: z.string(), runId: z.string() }).optional(),
  contextRunId: z.string().optional(),
  failedNodeId: z.string().optional(),
  instanceId: z.string().optional(),
  durationMs: z.number(),
  triggerType: z.string().optional(),
  triggerSummary: triggerSummarySchema.optional(),
  failedStep: stepNameSchema.optional(),
  procedureVersion: z.number().optional(),
  stepNames: z.record(z.string(), stepNameSchema),
  graphSnapshot: z.string().optional(),
});
