import type { HTTPBody } from "@antelopejs/interface-api";
import type { z } from "zod";
import { parseJsonText } from "../types/dataValue";

/**
 * zod's issues as the JSON value `JSON.stringify` writes for them, so a body
 * holding it serializes byte for byte as one holding the issues.
 */
export function zodIssuesJson(issues: readonly z.core.$ZodIssue[]): HTTPBody {
  return parseJsonText(JSON.stringify(issues)) ?? null;
}
