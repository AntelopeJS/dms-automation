import type { DataNodeType } from "@antelopejs/interface-dms-automation";
import type { DataValue } from "../../../types/dataValue";
import { isBoolean, isPlainScalar, isString } from "../../../types/guards";
import { decimalOrder, numberOf } from "./decimal";

const anyVal = { type: ["number", "string", "boolean", "null"] };
const resultBool = { type: "boolean" };

const modeProp = {
  type: "string",
  enum: ["auto", "number", "text"],
  default: "auto",
  description: "$dms_automation.types.compareMode",
};

function asText(value: DataValue): string {
  if (isPlainScalar(value)) return String(value ?? "");
  return JSON.stringify(value);
}

/** Kinds `auto` never equates: null, a boolean, anything else. */
function kindRank(value: DataValue): number {
  if (value === null || value === undefined) return 0;
  return isBoolean(value) ? 1 : 2;
}

/**
 * Where `a` stands against `b`: -1, 0 or 1. `auto` compares two values that
 * read as numbers as numbers (text from a payload or typed in a field
 * included: "10" is greater than "9"; two numbers written as text
 * exactly, however long or large), values of the same kind as text, and
 * ranks null before booleans before anything else, so null is never "" and
 * true is never "true".
 */
function order(
  id: string,
  a: DataValue,
  b: DataValue,
  mode: DataValue,
): number {
  const na = numberOf(a);
  const nb = numberOf(b);
  if (mode === "number") {
    if (na === undefined)
      throw new Error(`${id}: a is not a number (${asText(a)})`);
    if (nb === undefined)
      throw new Error(`${id}: b is not a number (${asText(b)})`);
  }
  if (mode !== "text" && na !== undefined && nb !== undefined) {
    return isString(a) && isString(b) ? decimalOrder(a, b) : Math.sign(na - nb);
  }
  if (mode === "auto") {
    const kinds = kindRank(a) - kindRank(b);
    if (kinds !== 0) return Math.sign(kinds);
  }
  return Math.sign(asText(a).localeCompare(asText(b)));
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
