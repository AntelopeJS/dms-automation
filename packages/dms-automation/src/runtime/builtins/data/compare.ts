import type { DataNodeType } from "@antelopejs/interface-dms-automation";
import type { DataValue } from "../../../types/dataValue";
import {
  isBoolean,
  isNumber,
  isPlainScalar,
  isString,
} from "../../../types/guards";

const anyVal = { type: ["number", "string", "boolean", "null"] };
const resultBool = { type: "boolean" };

const modeProp = {
  type: "string",
  enum: ["auto", "number", "text"],
  default: "auto",
  description: "$dms_automation.types.compareMode",
};

/** Decimal notation only: "0x10", "0b1" or "Infinity" stay text. */
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** The number a value stands for: a number, or text written as a decimal. */
function asNumber(value: DataValue): number | undefined {
  if (isNumber(value)) return Number.isFinite(value) ? value : undefined;
  if (!isString(value) || !DECIMAL.test(value.trim())) return undefined;
  return Number(value);
}

const INTEGER = /^([+-]?)(\d+)$/;

/** The integer a text writes, exact whatever its length. */
function asInteger(value: DataValue): bigint | undefined {
  const [, minus, digits] =
    (isString(value) && INTEGER.exec(value.trim())) || [];
  if (digits === undefined) return undefined;
  return minus === "-" ? -BigInt(digits) : BigInt(digits);
}

function asText(value: DataValue): string {
  if (isPlainScalar(value)) return String(value ?? "");
  return JSON.stringify(value);
}

function sign(n: number | bigint): number {
  return n > 0 ? 1 : n < 0 ? -1 : 0;
}

/** Kinds `auto` never equates: null, a boolean, anything else. */
function kindRank(value: DataValue): number {
  if (value === null || value === undefined) return 0;
  return isBoolean(value) ? 1 : 2;
}

/**
 * Where `a` stands against `b`: -1, 0 or 1. `auto` compares two values that
 * read as numbers as numbers (text from a payload or typed in a field
 * included: "10" is greater than "9"; two whole numbers written as text
 * exactly, however long), values of the same kind as text, and
 * ranks null before booleans before anything else, so null is never "" and
 * true is never "true".
 */
function order(
  id: string,
  a: DataValue,
  b: DataValue,
  mode: DataValue,
): number {
  const na = asNumber(a);
  const nb = asNumber(b);
  if (mode === "number") {
    if (na === undefined)
      throw new Error(`${id}: a is not a number (${asText(a)})`);
    if (nb === undefined)
      throw new Error(`${id}: b is not a number (${asText(b)})`);
  }
  if (mode !== "text" && na !== undefined && nb !== undefined) {
    const [ia, ib] = [asInteger(a), asInteger(b)];
    if (ia !== undefined && ib !== undefined) return sign(ia - ib);
    return sign(na - nb);
  }
  if (mode === "auto") {
    const kinds = kindRank(a) - kindRank(b);
    if (kinds !== 0) return sign(kinds);
  }
  return sign(asText(a).localeCompare(asText(b)));
}

function cmp(
  id: string,
  icon: string,
  test: (order: number) => boolean,
): DataNodeType {
  return {
    id,
    category: "compare",
    name: `$dms_automation.types.${id}.name`,
    description: `$dms_automation.types.${id}.description`,
    icon,
    inputSchema: { type: "object", properties: { a: anyVal, b: anyVal } },
    configSchema: { type: "object", properties: { mode: modeProp } },
    outputSchema: { type: "object", properties: { result: resultBool } },
    evaluate: ({
      a,
      b,
      mode,
    }: {
      a: DataValue;
      b: DataValue;
      mode?: DataValue;
    }) => {
      return { result: test(order(id, a, b, mode ?? "auto")) };
    },
  };
}

export const compareNodes: DataNodeType[] = [
  cmp("compare.eq", "i-ph-equals", (o) => o === 0),
  cmp("compare.neq", "i-ph-not-equals", (o) => o !== 0),
  cmp("compare.lt", "i-ph-less-than", (o) => o < 0),
  cmp("compare.gt", "i-ph-greater-than", (o) => o > 0),
  cmp("compare.lte", "i-ph-less-than-or-equal", (o) => o <= 0),
  cmp("compare.gte", "i-ph-greater-than-or-equal", (o) => o >= 0),
];
