import {
  isJsonValue,
  isNonEmptyScalar,
  isScalar,
  isString,
} from "../../utils/json";
import type {
  DataNodeType,
  JsonSchema,
  JsonSchemaProperty,
} from "../../composables/useGraphConnect";

export function asString(v: unknown): string {
  return isScalar(v) ? String(v) : "";
}

export function asNumber(v: unknown): number | undefined {
  const n = isNonEmptyScalar(v) ? Number(v) : Number.NaN;
  return Number.isNaN(n) ? undefined : n;
}

export function asBool(v: unknown): boolean {
  return isJsonValue(v) && !!v;
}

/**
 * Whether `prop.type` is `"string"` or an array of scalar types that includes
 * `"string"`: such a field renders a plain string input instead of a JSON
 * textarea (compare-node ports). A type that also takes an object or an array
 * (an HTTP body) keeps the JSON editor, which still accepts plain text.
 */
export function isStringish(prop: JsonSchemaProperty): boolean {
  const types = [prop.type].flat();
  return (
    types.includes("string") &&
    !types.includes("object") &&
    !types.includes("array")
  );
}

export function isNumberish(prop: JsonSchemaProperty): boolean {
  const types = [prop.type].flat();
  return (
    (types.includes("number") || types.includes("integer")) &&
    !types.includes("string")
  );
}

export function isBoolish(prop: JsonSchemaProperty): boolean {
  const types = [prop.type].flat();
  return (
    types.includes("boolean") &&
    !types.includes("string") &&
    !types.includes("number")
  );
}

export function arrayToText(v: unknown): string {
  if (Array.isArray(v)) return v.map(String).join("\n");
  return isString(v) ? v : "";
}

export function textToArray(s: string): string[] {
  return s
    .split("\n")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

/**
 * A data node's form: its input schema (wired-port fields) merged with its
 * config schema (in-place config fields, e.g. a constant's value). The config
 * schema wins on key collisions; a node declaring only one schema is unaffected.
 */
export function dataNodeSchema(t: DataNodeType): JsonSchema | null {
  if (!t.configSchema) return t.inputSchema ?? null;
  return {
    type: "object",
    properties: {
      ...t.inputSchema?.properties,
      ...t.configSchema.properties,
    },
    required: [
      ...(t.inputSchema?.required ?? []),
      ...(t.configSchema.required ?? []),
    ],
  };
}

/** A field key in words: "maxAttempts" becomes "Max attempts". */
export function nameInWords(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .replace(
      /\b(id|url)(s?)\b/g,
      (_, word: string, plural: string) => word.toUpperCase() + plural,
    );
  return words.charAt(0).toUpperCase() + words.slice(1);
}
