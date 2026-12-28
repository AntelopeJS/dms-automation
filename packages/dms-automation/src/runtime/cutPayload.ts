import type { JsonObject } from "@antelopejs/interface-dms-automation";
import {
  type DataValue,
  isDataRecord,
  parseJsonText,
} from "../types/dataValue";
import { isNumber, isString } from "../types/guards";
import type { LogEntry, RunLog } from "../types/runLog";
import {
  clearNamesOf,
  isEngineMessage,
  isSensitiveHeader,
  redactedStoredRun,
  scrubText,
  type StoredRunSecrets,
  storedSecretsOf,
} from "./boundRunLog";

/** Shown in place of what a run logged when nothing can tell a credential in it. */
export const UNCHECKED_TEXT =
  "[hidden: the payload of this run was too large to keep, so this text cannot be checked for credentials]";

function parsed(json: string): DataValue {
  try {
    return parseJsonText(json);
  } catch {
    return undefined;
  }
}

/** What is stored in place of a payload too large to keep. */
interface CutPayload {
  originalBytes: number;
  preview: string;
  /** The names stored in clear; absent from the runs of earlier releases. */
  clearNames?: string[];
}

function cutPayloadOf(stored: string | undefined): CutPayload | undefined {
  const marker = stored ? parsed(stored) : undefined;
  if (!isDataRecord(marker) || marker.truncated !== true) return undefined;
  const { originalBytes, preview, clearNames } = marker;
  if (!isNumber(originalBytes) || !isString(preview)) return undefined;
  return Array.isArray(clearNames)
    ? { originalBytes, preview, clearNames: clearNames.filter(isString) }
    : { originalBytes, preview };
}

/**
 * The names a preview shows in clear, when it holds the headers and the query
 * whole: a webhook's payload has them before its body. A query parameter can
 * be named `body` too, and the text before that one is no whole object.
 */
function namesInPreview(preview: string): string[] | undefined {
  for (const { index } of preview.matchAll(/,"body":/g)) {
    const head = parsed(`${preview.slice(0, index)}}`);
    if (isDataRecord(head) && "headers" in head && "query" in head) {
      return clearNamesOf(head);
    }
  }
  return undefined;
}

/**
 * Whether a run may quote a credential nothing can find any more: its payload
 * was cut, and a name now sensitive was stored in clear, or may have been.
 */
export function isUnchecked(storedPayload: string | undefined): boolean {
  const cut = cutPayloadOf(storedPayload);
  if (!cut) return false;
  const names = cut.clearNames ?? namesInPreview(cut.preview);
  return names === undefined || names.some(isSensitiveHeader);
}

/** A stored error as it may be shown, by the payload stored with it. */
export function shownError(
  error: string,
  storedPayload: string | undefined,
): string {
  return isUnchecked(storedPayload)
    ? UNCHECKED_TEXT
    : scrubText(error, storedSecretsOf(storedPayload));
}

/** What the engine logs around a run, from the graph, ids and counts alone. */
const RUN_MESSAGE =
  /^(caused by run |run failed: graph validation failed: |flatten failed: |log truncated: )/;

/** The node kinds whose own messages quote no value. */
const QUIET_KINDS = new Set(["foreach", "parallel"]);

function quotesNoValue(entry: LogEntry): boolean {
  if (isEngineMessage(entry)) return true;
  const { source, nodeId, nodeKind, message } = entry;
  if (source === "log") return isString(nodeKind) && QUIET_KINDS.has(nodeKind);
  return nodeId ? nodeKind === "data" : RUN_MESSAGE.test(message);
}

const UNCHECKED_VALUE = { type: "string", value: UNCHECKED_TEXT };

/**
 * A Retry that gave up is told by the `error` of its output, which the trace
 * reads the branch from.
 */
function uncheckedOutput(output: DataValue, nodeKind: LogEntry["nodeKind"]) {
  const gaveUp =
    nodeKind === "retry" &&
    isDataRecord(output) &&
    isDataRecord(output.value) &&
    "error" in output.value;
  return gaveUp
    ? { type: "object", value: { error: UNCHECKED_TEXT } }
    : UNCHECKED_VALUE;
}

/** What a step logged, with its timing and the names of its inputs alone. */
function uncheckedValue({ source, nodeKind, value }: LogEntry): DataValue {
  if (source === "log" || !isDataRecord(value)) return UNCHECKED_TEXT;
  const { durationMs, incomingEdges, inputs, output } = value;
  const shown: JsonObject = {};
  if (isNumber(durationMs)) shown.durationMs = durationMs;
  if (incomingEdges !== undefined) shown.incomingEdges = incomingEdges;
  if (isDataRecord(inputs)) {
    shown.inputs = Object.fromEntries(
      Object.keys(inputs).map((name) => [name, UNCHECKED_VALUE]),
    );
  }
  if (output !== undefined) shown.output = uncheckedOutput(output, nodeKind);
  return shown;
}

function uncheckedLog(log: RunLog): RunLog {
  return {
    ...log,
    entries: log.entries.map((entry) => {
      const shown = { ...entry };
      if (!quotesNoValue(entry)) shown.message = UNCHECKED_TEXT;
      if (entry.value !== undefined && entry.value !== null) {
        shown.value = uncheckedValue(entry);
      }
      return shown;
    }),
  };
}

/**
 * The fields of a stored run to show in place of its own, `undefined` when it
 * holds no credential: scrubbed of those its payload tells, or hidden when
 * its payload was cut and cannot tell them.
 */
export function shownStoredRun(
  run: StoredRunSecrets,
): StoredRunSecrets | undefined {
  if (!isUnchecked(run.triggerPayload)) return redactedStoredRun(run);
  return {
    triggerPayload: JSON.stringify({
      truncated: true,
      originalBytes: cutPayloadOf(run.triggerPayload)?.originalBytes,
      preview: UNCHECKED_TEXT,
    }),
    errorMessage: run.errorMessage ? UNCHECKED_TEXT : run.errorMessage,
    logs: run.logs ? uncheckedLog(run.logs) : run.logs,
  };
}
