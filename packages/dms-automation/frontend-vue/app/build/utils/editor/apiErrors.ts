import {
  isAbsentOr,
  isJsonValue,
  isList,
  isRecord,
  isString,
  isStringList,
} from "../../../utils/json";
import type { JsonValue } from "../../../utils/json";
import type { GraphIssue } from "../../types/editor";

interface RefusalIssue {
  severity?: string;
  message?: string;
  code?: string;
  params?: Record<string, JsonValue>;
  nodeId?: string;
  path?: unknown[];
}

interface TemplateErrorData {
  error?: string;
  issues?: Array<RefusalIssue | string>;
  cycle?: string[];
}

function isJsonParams(value: unknown): value is Record<string, JsonValue> {
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function isRefusalIssue(value: unknown): value is RefusalIssue {
  return (
    isRecord(value) &&
    isAbsentOr(value.severity, isString) &&
    isAbsentOr(value.message, isString) &&
    isAbsentOr(value.code, isString) &&
    isAbsentOr(value.params, isJsonParams) &&
    isAbsentOr(value.nodeId, isString) &&
    isAbsentOr(value.path, isList)
  );
}

function isRefusalIssueList(
  value: unknown,
): value is Array<RefusalIssue | string> {
  return (
    Array.isArray(value) &&
    value.every((issue) => isString(issue) || isRefusalIssue(issue))
  );
}

function isRefusalData(
  value: unknown,
): value is { issues: Array<RefusalIssue | string> } {
  return isRecord(value) && isRefusalIssueList(value.issues);
}

function isErrorWithData(error: unknown): error is { data: unknown } {
  return isRecord(error) && "data" in error;
}

function graphIssueOf(issue: RefusalIssue | string): GraphIssue {
  if (isString(issue)) return { severity: "error", message: issue };
  return {
    severity: issue.severity === "warning" ? "warning" : "error",
    message: issue.message ?? "",
    code: issue.code,
    params: issue.params,
    nodeId: issue.nodeId,
  };
}

/** Whether a refusal names a field of the body other than the graph (zod issues carry its path). */
function concernsOtherThanGraph(issue: RefusalIssue | string): boolean {
  return (
    !isString(issue) && Array.isArray(issue.path) && issue.path[0] !== "graph"
  );
}

export function issuesOf(error: unknown): GraphIssue[] | null {
  if (isErrorWithData(error)) {
    return isRefusalData(error.data) &&
      !error.data.issues.some(concernsOtherThanGraph)
      ? error.data.issues.map(graphIssueOf)
      : null;
  }
  return null;
}

function isTemplateErrorData(value: unknown): value is TemplateErrorData {
  return (
    isRecord(value) &&
    isAbsentOr(value.error, isString) &&
    isAbsentOr(value.issues, isRefusalIssueList) &&
    isAbsentOr(value.cycle, isStringList)
  );
}

function templateIssueLine(issue: RefusalIssue | string): string {
  if (isString(issue)) return issue;
  const path = Array.isArray(issue.path) ? issue.path.join(".") : "";
  const message = issue.message ?? "invalid";
  return path ? `${path}: ${message}` : message;
}

function describeTemplateError(data: TemplateErrorData): string | null {
  const head = data.error ?? "Request failed";
  if (data.issues && data.issues.length > 0)
    return `${head}\n${data.issues.map(templateIssueLine).join("\n")}`;
  if (data.cycle && data.cycle.length > 0)
    return `${head}: ${data.cycle.join(" → ")}`;
  return null;
}

/** Formats structured template validation issues and reference cycles. */
export function formatTemplateError(err: unknown): string | null {
  if (isErrorWithData(err)) {
    return isTemplateErrorData(err.data)
      ? describeTemplateError(err.data)
      : null;
  }
  return null;
}
