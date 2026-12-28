import type {
  JsonObject,
  JsonSchema,
  JsonValue,
} from "@antelopejs/interface-dms-automation";
import {
  type DataValue,
  isDataRecord,
  parseJsonText,
} from "../types/dataValue";
import type { FireNode, LogEntry, RunLog } from "../types/runLog";
import { isBigInt, isNumber, isObject, isString } from "../types/guards";
import { propertiesOf } from "./schemaProperties";

/**
 * Budgets for what a single run persists. A run is stored as one document, so
 * an unbounded log or payload (a long foreach, a large webhook body) can exceed
 * the database's document size limit (16 MB on MongoDB) — the insert then
 * fails and the run leaves no record at all. These keep the document well
 * below that limit. They are a product choice, not a hard constraint.
 */
export const MAX_LOG_ENTRIES = 2000;
export const MAX_LOG_BYTES = 4 * 1024 * 1024;
export const MAX_TRIGGER_PAYLOAD_BYTES = 256 * 1024;

/** Characters of an oversized payload kept as a preview in its marker. */
const TRIGGER_PAYLOAD_PREVIEW_CHARS = 4096;

/** Characters from which a text is measured apart, once for all its entries. */
const LONG_TEXT_CHARS = 1024;

/**
 * Measures values as JSON, in bytes, as an estimate of their stored size.
 * Values JSON can't encode (circular structures) count as over budget.
 *
 * The steps of a loop often log the same large value: a long text, and an
 * object met before, are measured once and their size reused.
 */
function jsonMeter(): (value: LogEntry | FireNode | FireNode[]) => number {
  const met = new Set<DataValue>();
  const sizes = new Map<DataValue, number>();

  const isReused = (value: DataValue): boolean => {
    if (isString(value)) return value.length > LONG_TEXT_CHARS;
    if (!isObject(value)) return false;
    if (met.has(value)) return true;
    met.add(value);
    return false;
  };
  const measure = (root: DataValue): number => {
    let reused = 0;
    const json = JSON.stringify(root, (key, value: bigint | DataValue) => {
      if (isBigInt(value)) return value.toString();
      if (!isReused(value) || (key === "" && value === root)) return value;
      reused += sizeOf(value);
      return 0;
    });
    return Buffer.byteLength(json) + reused;
  };
  const sizeOf = (value: DataValue): number => {
    let size = sizes.get(value);
    if (size === undefined) {
      sizes.set(value, Number.POSITIVE_INFINITY);
      size = measure(value);
      sizes.set(value, size);
    }
    return size;
  };
  return (value) => {
    try {
      return measure(value);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  };
}

/**
 * The error entries, each followed by the entry that opened its step, the
 * last error first: it is the one that can have ended the run.
 */
function failuresOf(entries: readonly LogEntry[]): number[] {
  const opened = new Map<string, number>();
  const failures: number[][] = [];
  entries.forEach((entry, i) => {
    const step = `${entry.fireId}#${entry.nodeId}`;
    if (entry.message === "executing") opened.set(step, i);
    if (entry.level === "error") failures.push([i, opened.get(step) ?? i]);
  });
  return failures.reverse().flat();
}

/**
 * The order entries are kept in when a log is over budget: its errors first
 * (the failure must survive), then its start and its end, taken in turn, so
 * what is dropped is the middle of the run (typically the repeated iterations
 * of a long loop).
 */
function keepOrder(entries: readonly LogEntry[]): number[] {
  const order = failuresOf(entries);
  let head = 0;
  let tail = entries.length - 1;
  while (head <= tail) {
    order.push(head++);
    if (head <= tail) order.push(tail--);
  }
  return order;
}

/**
 * Cap the persisted log at MAX_LOG_ENTRIES entries and MAX_LOG_BYTES. The
 * errors are kept first, the last one before the others and without its value
 * when that alone is too large, then the start and the end of the run; the
 * middle is dropped, counted in `truncated`, and announced by a final warn
 * entry. Only the fires the kept entries hang from (with their ancestors) are
 * kept, and they count against the byte budget: a loop of many iterations
 * otherwise stores a fire per iteration. A log within budget is returned
 * unchanged.
 *
 * reduce, not Math.max(...spread): an oversized log is exactly the case
 * where spreading every seq could exceed the engine's argument limit.
 */
export function boundRunLog(log: RunLog): RunLog {
  const byteSize = jsonMeter();
  const entrySizes = log.entries.map(byteSize);
  const entriesBytes = entrySizes.reduce((a, b) => a + b, 0);
  const firesBytes = byteSize(log.fires);
  if (
    log.entries.length <= MAX_LOG_ENTRIES &&
    firesBytes + entriesBytes <= MAX_LOG_BYTES
  ) {
    return log;
  }

  const fireById = new Map(log.fires.map((f) => [f.id, f]));
  const keptFires = new Set<string>();
  const missingFires = (fireId: string): FireNode[] => {
    const chain: FireNode[] = [];
    let fire = fireById.get(fireId);
    while (fire && !keptFires.has(fire.id)) {
      chain.push(fire);
      fire = fire.parentFireId ? fireById.get(fire.parentFireId) : undefined;
    }
    return chain;
  };

  const rootFire = log.fires.find((f) => f.parentFireId === null);
  const maxKept = MAX_LOG_ENTRIES - 1;
  let budget = MAX_LOG_BYTES - 1024;
  if (rootFire) {
    keptFires.add(rootFire.id);
    budget -= byteSize(rootFire);
  }
  const keptEntries = new Map<number, LogEntry>();
  for (const i of keepOrder(log.entries)) {
    if (keptEntries.size >= maxKept) break;
    let entry = log.entries[i];
    if (!entry || keptEntries.has(i)) continue;
    const fires = missingFires(entry.fireId);
    const firesSize = fires.reduce((a, f) => a + byteSize(f), 0);
    let size = (entrySizes[i] ?? 0) + firesSize;
    if (size > budget && entry.level === "error") {
      const { value: _tooLarge, ...withoutValue } = entry;
      entry = withoutValue;
      size = byteSize(entry) + firesSize;
    }
    if (size > budget) continue;
    keptEntries.set(i, entry);
    for (const f of fires) keptFires.add(f.id);
    budget -= size;
  }

  const kept = [...keptEntries].sort(([a], [b]) => a - b).map(([, e]) => e);
  const dropped = log.entries.length - kept.length;
  if (dropped === 0) return { ...log, entries: kept };
  const last = kept.at(-1);
  const maxSeq = [...log.entries, ...log.fires].reduce(
    (max, e) => Math.max(max, e.seq),
    -1,
  );
  kept.push({
    fireId: rootFire?.id ?? last?.fireId ?? "",
    ts: last?.ts ?? 0,
    seq: maxSeq + 1,
    level: "warn",
    source: "exec",
    message: `log truncated: ${dropped} entries dropped`,
  });
  return {
    fires: log.fires.filter((f) => keptFires.has(f.id)),
    entries: kept,
    truncated: dropped,
  };
}

/** The value a credential is stored and shown with. */
export const REDACTED = "[redacted]";

/**
 * Header and query parameter names whose value is a credential: these names,
 * and any name matching the pattern (a token, a signature, an HMAC, a key…).
 */
const SENSITIVE_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "auth",
  "key",
  "sig",
]);
const SENSITIVE_NAME_PATTERN =
  /token|secret|signature|hmac|passw(or)?d|session|api[-_]?key|access[-_]?key|^x-auth|[-_]key$/i;

/** More names the project marks as credentials (`runs.sensitiveNames`). */
let projectNames: string[] = [];

/**
 * Add the project's own credential names (`runs.sensitiveNames`): a header or
 * query parameter whose name contains one of them is redacted too.
 */
export function configureRedaction(names: readonly string[] | undefined): void {
  projectNames = (names ?? [])
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * A header or query parameter that carries a credential: its value is never
 * stored, shown or replayed.
 */
export function isSensitiveHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    SENSITIVE_NAMES.has(lower) ||
    SENSITIVE_NAME_PATTERN.test(lower) ||
    projectNames.some((n) => lower.includes(n))
  );
}

/**
 * A copy of a set of headers (or query parameters) with the value of each
 * secret one replaced by {@link REDACTED}; anything but a plain object comes
 * back as it is.
 */
function redactHeaders(headers: DataValue): DataValue {
  if (!isDataRecord(headers)) return headers;
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      isSensitiveHeader(name) ? REDACTED : value,
    ]),
  );
}

/**
 * A trigger payload as it is stored and shown: the headers and query
 * parameters a webhook received keep their names, but not the value of a
 * credential (Authorization, Cookie, ?token=…). The run itself received them
 * in full.
 */
function redactPayload(payload: DataValue): DataValue {
  if (!isDataRecord(payload)) return payload;
  const redacted = { ...payload };
  if ("headers" in payload) redacted.headers = redactHeaders(payload.headers);
  if ("query" in payload) redacted.query = redactHeaders(payload.query);
  return redacted;
}

/** The headers and query parameters of a payload whose value is not {@link REDACTED}. */
export function clearNamesOf(payload: DataValue): string[] {
  if (!isDataRecord(payload)) return [];
  return [payload.headers, payload.query].flatMap((group) =>
    isDataRecord(group)
      ? Object.keys(group).filter((name) => group[name] !== REDACTED)
      : [],
  );
}

/** `text` as a regular expression matching it literally. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Shorter values are too common to be told from other text. */
const MIN_SECRET_LENGTH = 6;

/**
 * The forms a credential is copied in: whole, its token after the scheme
 * ("Bearer <token>"), and each value of a cookie ("a=<value>; b=<value>").
 */
function secretForms(value: string): string[] {
  const forms = [value, value.split(" ").at(-1) ?? ""];
  for (const pair of value.split(";")) forms.push(pair.split("=")[1] ?? "");
  return forms.map((f) => f.trim());
}

/**
 * The string values of the credentials in a set of headers or parameters. Of
 * a cookie being set, its attributes (`Path`, `Domain`…) are left out.
 */
function credentialValues(group: DataValue): string[] {
  if (!isDataRecord(group)) return [];
  return Object.entries(group)
    .filter(([name]) => isSensitiveHeader(name))
    .flatMap(([name, value]) => {
      const texts = [value].flat().filter(isString);
      return name.toLowerCase() === "set-cookie"
        ? texts.map((text) => text.split(";")[0] ?? "")
        : texts;
    });
}

/** The credentials some sets of headers or parameters carry, in every form a step may copy them in. */
function headerSecretsOf(...groups: DataValue[]): string[] {
  const forms = groups
    .flatMap(credentialValues)
    .flatMap(secretForms)
    .filter((form) => form.length >= MIN_SECRET_LENGTH && form !== REDACTED);
  return longestFirst(forms);
}

/** Each secret once, a longer one before those it contains, so none is cut in half. */
export function longestFirst(secrets: Iterable<string>): string[] {
  return [...new Set(secrets)].sort((a, b) => b.length - a.length);
}

/**
 * A copy of `values` fit for the run log: the fields `schema` marks
 * `"x-redact": "headers"` (HTTP header maps) have their credentials masked.
 * Only the log is masked; the node ran with the real values. The credentials
 * are added to `credentials`, to scrub them where another step copied them.
 */
export function redactHeaderFields(
  values: JsonObject,
  schema: JsonSchema | undefined,
  { credentials }: { credentials: Set<string> },
): JsonObject {
  const out = { ...values };
  for (const [name, prop] of Object.entries(propertiesOf(schema))) {
    if (prop["x-redact"] === "headers" && Object.hasOwn(out, name)) {
      for (const secret of headerSecretsOf(out[name])) credentials.add(secret);
      out[name] = redactHeaders(out[name]);
    }
  }
  return out;
}

/**
 * The credentials a trigger payload carries, in every form a step may have
 * copied them in, so they can be scrubbed from what the run logged.
 */
export function secretsOf(payload: DataValue): string[] {
  return isDataRecord(payload)
    ? headerSecretsOf(payload.headers, payload.query)
    : [];
}

/** `text` with every occurrence of the given secrets replaced by {@link REDACTED}. */
export function scrubText(text: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (scrubbed, s) => scrubbed.replaceAll(s, REDACTED),
    text,
  );
}

/** `value` with the given secrets scrubbed from its strings at any depth. */
function scrubJson(value: JsonValue, secrets: readonly string[]): JsonValue {
  if (isString(value)) return scrubText(value, secrets);
  if (Array.isArray(value))
    return value.map((item) => scrubJson(item, secrets));
  if (isDataRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, item]) => [
        k,
        item === undefined ? item : scrubJson(item, secrets),
      ]),
    );
  }
  return value;
}

/** What the executor logs around a run and each of its steps. */
const EXECUTOR_MESSAGES = new Set([
  "run started",
  "executing",
  "executed",
  "run ok",
]);

/** The node kinds that log the branch they took: `branch: <port>`. */
const BRANCHING_KINDS = new Set(["if", "switch"]);

/**
 * Whether a message is made of the engine's own words and of names from the
 * graph, never of what the trigger or a step received. The trace reads a run
 * by the exact text of these messages.
 */
export function isEngineMessage({
  source,
  message,
  nodeKind,
}: LogEntry): boolean {
  return source === "exec"
    ? EXECUTOR_MESSAGES.has(message)
    : isString(nodeKind) && BRANCHING_KINDS.has(nodeKind);
}

/**
 * `log` with every occurrence of the given secrets replaced by
 * {@link REDACTED} in its messages and logged values (a step's inputs and
 * output). Its ids, kinds, ports and engine messages hold nothing the run
 * received, and stay as they are: whoever sends a credential chooses its text,
 * and could otherwise blank them. Returned as it is when there is no secret.
 */
export function scrubRunLog(log: RunLog, secrets: readonly string[]): RunLog {
  if (secrets.length === 0) return log;
  const text = (t: string): string => scrubText(t, secrets);
  return {
    ...log,
    entries: log.entries.map((entry) => {
      const scrubbed = { ...entry };
      if (!isEngineMessage(entry)) scrubbed.message = text(entry.message);
      if (entry.value !== undefined) {
        scrubbed.value = scrubJson(entry.value, secrets);
      }
      return scrubbed;
    }),
  };
}

/**
 * The credentials a stored payload still holds in clear: those of a run
 * stored before the project marked their name as sensitive, to scrub from its
 * log when it is read.
 */
export function storedSecretsOf(stored: string | undefined): string[] {
  try {
    return secretsOf(stored ? parseJsonText(stored) : null);
  } catch {
    return [];
  }
}

/**
 * Serialize a trigger payload for storage, its secret headers redacted. A
 * payload over MAX_TRIGGER_PAYLOAD_BYTES is replaced by a JSON marker carrying
 * its original size and a short preview, so the stored value stays valid JSON.
 * The marker names what it stored in clear, for the day the project marks one
 * of these names as sensitive, unless the names are too long to keep.
 */
export function serializeTriggerPayload(payload: DataValue): string {
  const redacted = redactPayload(payload);
  const json = JSON.stringify(redacted ?? null);
  const bytes = Buffer.byteLength(json);
  if (bytes <= MAX_TRIGGER_PAYLOAD_BYTES) return json;
  const clearNames = clearNamesOf(redacted);
  const isShort = clearNames.join().length <= TRIGGER_PAYLOAD_PREVIEW_CHARS;
  return JSON.stringify({
    truncated: true,
    originalBytes: bytes,
    preview: json.slice(0, TRIGGER_PAYLOAD_PREVIEW_CHARS),
    clearNames: isShort ? clearNames : undefined,
  });
}

/** A stored trigger payload, read back: the payload, or the marker of one too large to keep. */
export type StoredPayload =
  | { kept: true; payload: DataValue }
  | { kept: false; originalBytes: number };

/**
 * Read a payload stored by {@link serializeTriggerPayload}, its credentials
 * redacted: a payload stored before the project marked a name as sensitive is
 * redacted on read, for the trace, a re-run and Run now alike.
 */
export function readTriggerPayload(stored: string | undefined): StoredPayload {
  let parsed: DataValue;
  try {
    parsed = stored ? parseJsonText(stored) : null;
  } catch {
    return { kept: true, payload: stored };
  }
  if (
    isDataRecord(parsed) &&
    parsed.truncated === true &&
    isNumber(parsed.originalBytes)
  ) {
    return { kept: false, originalBytes: parsed.originalBytes };
  }
  return { kept: true, payload: redactPayload(parsed) };
}

/**
 * A stored payload as it may be shown: one stored before the project marked a
 * name as sensitive is redacted now. A marker or a value that is not JSON
 * comes back as it is.
 */
export function redactStoredPayload(
  stored: string | undefined,
): string | undefined {
  const read = readTriggerPayload(stored);
  if (!read.kept || !stored) return stored;
  try {
    JSON.parse(stored);
  } catch {
    return stored;
  }
  return JSON.stringify(read.payload ?? null);
}

/** The fields of a stored run that may hold a credential it received. */
export interface StoredRunSecrets {
  triggerPayload?: string;
  errorMessage?: string;
  logs?: RunLog;
}

/**
 * The fields of a run stored before the project marked a name as sensitive,
 * rewritten without the credentials: its payload redacted, and the values its
 * payload holds in clear scrubbed from its error and its log. `undefined` when
 * there is nothing to rewrite.
 */
export function redactedStoredRun(
  run: StoredRunSecrets,
): StoredRunSecrets | undefined {
  const triggerPayload = redactStoredPayload(run.triggerPayload);
  const secrets = storedSecretsOf(run.triggerPayload);
  if (triggerPayload === run.triggerPayload && secrets.length === 0) {
    return undefined;
  }
  return {
    triggerPayload,
    errorMessage: isString(run.errorMessage)
      ? scrubText(run.errorMessage, secrets)
      : run.errorMessage,
    logs: isObject(run.logs) ? scrubRunLog(run.logs, secrets) : run.logs,
  };
}
