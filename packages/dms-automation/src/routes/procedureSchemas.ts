import { z } from "zod";
import { type DataValue, isDataRecord, isDataValue } from "../types/dataValue";
import { procedureGraphSchema } from "./graphSchema";

/** What a run hands its trigger: a value of the JSON body. */
const payloadSchema = z.custom<DataValue>(isDataValue);

export const MAX_NAME_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2000;

const nameSchema = z.string().trim().min(1).max(MAX_NAME_LENGTH);
const descriptionSchema = z.string().max(MAX_DESCRIPTION_LENGTH);

/**
 * A save names the revision it was loaded at: a procedure written since
 * (another tab, a pause from the list) is not overwritten.
 */
export const procedureUpdateSchema = z.object({
  name: nameSchema,
  description: descriptionSchema.optional(),
  enabled: z.boolean(),
  graph: procedureGraphSchema,
  expectedRevision: z.number().int(),
});

const STARTERS = ["webhook", "schedule.cron", "manual"] as const;

export type Starter = (typeof STARTERS)[number];

export const newProcedureSchema = z.object({
  name: nameSchema,
  trigger: z.enum(STARTERS),
  description: descriptionSchema.nullish(),
});

export const importSchema = z.object({ json: z.string().min(1) });

export const exportedSchema = z.object({
  name: nameSchema,
  description: descriptionSchema.optional(),
  graph: procedureGraphSchema,
});

/**
 * Pause or resume. `restorePause` (undoing a resume) keeps the time and
 * author of the pause the resume ended.
 */
export const enabledSchema = z.object({
  enabled: z.boolean(),
  restorePause: z.boolean().optional(),
});

export const validateSchema = z.object({
  graph: procedureGraphSchema,
  enabled: z.boolean().optional(),
  procedureId: z.string().optional(),
  name: z.string().optional(),
});

export const runNowSchema = z
  .object({
    payload: payloadSchema.optional(),
    triggerNodeId: z.string().optional(),
  })
  .nullish();

export const testSchema = z.object({
  graph: procedureGraphSchema,
  payload: payloadSchema.optional(),
  triggerNodeId: z.string().optional(),
  /**
   * The user confirmed the steps the test executes for real (see
   * `POST /:id/test-effects`); without it, a draft with such steps is
   * refused before anything runs.
   */
  confirmRealEffects: z.boolean().optional(),
});

/** The draft whose real effects a test would have. */
export const testEffectsSchema = z.object({ graph: procedureGraphSchema });

const IMPORT = "$dms_automation.importProcedure";

/**
 * Why an import is not a procedure, for the field under the JSON, as a key
 * the form translates and its parameters: not an object, no name or no graph, a
 * step kind this installation does not have, a group without ports, a name or a
 * description out of bounds, or a graph of another shape.
 */
export function importErrorOf(
  raw: DataValue,
  issues: readonly z.core.$ZodIssue[],
) {
  const missing =
    !isDataRecord(raw) ||
    issues.some(
      (i) => i.path.length === 1 && raw[String(i.path[0])] === undefined,
    );
  if (missing || issues.length === 0) {
    return { message: `${IMPORT}.notProcedure` };
  }
  if (issues.every((i) => i.path.length === 1 && i.path[0] !== "graph")) {
    return {
      message: `${IMPORT}.invalidDetails`,
      params: { name: MAX_NAME_LENGTH, description: MAX_DESCRIPTION_LENGTH },
    };
  }
  if (
    issues.some((i) => i.path.at(-1) === "kind" && i.path.at(-3) === "nodes")
  ) {
    return { message: `${IMPORT}.unknownKind` };
  }
  const portless = issues.find(
    (i) => i.code === "custom" && i.path.at(-1) === "ports",
  );
  return portless?.code === "custom"
    ? {
        message: `${IMPORT}.groupNoPorts`,
        params: { group: String(portless.params?.group) },
      }
    : { message: `${IMPORT}.invalidGraph` };
}
