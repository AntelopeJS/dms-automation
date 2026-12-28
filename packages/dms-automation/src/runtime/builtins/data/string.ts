import type { DataNodeType } from "@antelopejs/interface-dms-automation";
import { type DataValue, inputText } from "../../../types/dataValue";
import { operand } from "./decimal";

const strProp = { type: "string", default: "" };
const numProp = { type: "number", default: 0 };
const resultStr = { type: "string" };
const resultBool = { type: "boolean" };
const resultNum = { type: "number" };
const resultArr = { type: "array", items: { type: "string" } };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The characters of `s` as a reader counts them: an emoji or an accented
 * letter is one character, where `s.length` counts UTF-16 code units and
 * `substring` can cut one in half.
 */
function characters(s: string): string[] {
  return Array.from(graphemes.segment(s), (g) => g.segment);
}

/** `split`, an empty separator splitting between characters. */
function pieces(s: string, separator: string): string[] {
  return separator === "" ? characters(s) : s.split(separator);
}

/** `substring` semantics (clamped, swapped when reversed) over characters. */
function slice(s: string, start: number, end: number | undefined): string {
  const chars = characters(s);
  const clamp = (n: number): number =>
    Math.min(Math.max(Math.trunc(n), 0), chars.length);
  const from = clamp(start);
  const to = end === undefined ? chars.length : clamp(end);
  return chars.slice(Math.min(from, to), Math.max(from, to)).join("");
}

export const stringNodes: DataNodeType[] = [
  {
    id: "string.concat",
    category: "string",
    name: "$dms_automation.types.string.concat.name",
    description: "$dms_automation.types.string.concat.description",
    icon: "i-ph-text-aa",
    inputSchema: { type: "object", properties: { a: strProp, b: strProp } },
    outputSchema: { type: "object", properties: { result: resultStr } },
    evaluate: ({ a, b }: { a: DataValue; b: DataValue }) => {
      return { result: inputText(a) + inputText(b) };
    },
  },
  {
    id: "string.length",
    category: "string",
    name: "$dms_automation.types.string.length.name",
    description: "$dms_automation.types.string.length.description",
    icon: "i-ph-ruler",
    inputSchema: { type: "object", properties: { s: strProp } },
    outputSchema: { type: "object", properties: { result: resultNum } },
    evaluate: ({ s }: { s: DataValue }) => ({
      result: characters(inputText(s)).length,
    }),
  },
  {
    id: "string.substring",
    category: "string",
    name: "$dms_automation.types.string.substring.name",
    description: "$dms_automation.types.string.substring.description",
    icon: "i-ph-text-columns",
    inputSchema: {
      type: "object",
      properties: { s: strProp, start: numProp, end: { type: "number" } },
    },
    outputSchema: { type: "object", properties: { result: resultStr } },
    evaluate: ({
      s,
      start,
      end,
    }: {
      s: DataValue;
      start: DataValue;
      end?: DataValue;
    }) => {
      return {
        result: slice(
          inputText(s),
          operand("string.substring", "start", start ?? 0),
          end === undefined || end === null
            ? undefined
            : operand("string.substring", "end", end),
        ),
      };
    },
  },
  {
    id: "string.toLowerCase",
    category: "string",
    name: "$dms_automation.types.string.toLowerCase.name",
    description: "$dms_automation.types.string.toLowerCase.description",
    icon: "i-ph-text-aa",
    inputSchema: { type: "object", properties: { s: strProp } },
    outputSchema: { type: "object", properties: { result: resultStr } },
    evaluate: ({ s }: { s: DataValue }) => ({
      result: inputText(s).toLowerCase(),
    }),
  },
  {
    id: "string.toUpperCase",
    category: "string",
    name: "$dms_automation.types.string.toUpperCase.name",
    description: "$dms_automation.types.string.toUpperCase.description",
    icon: "i-ph-text-aa",
    inputSchema: { type: "object", properties: { s: strProp } },
    outputSchema: { type: "object", properties: { result: resultStr } },
    evaluate: ({ s }: { s: DataValue }) => ({
      result: inputText(s).toUpperCase(),
    }),
  },
  {
    id: "string.trim",
    category: "string",
    name: "$dms_automation.types.string.trim.name",
    description: "$dms_automation.types.string.trim.description",
    icon: "i-ph-broom",
    inputSchema: { type: "object", properties: { s: strProp } },
    outputSchema: { type: "object", properties: { result: resultStr } },
    evaluate: ({ s }: { s: DataValue }) => ({
      result: inputText(s).trim(),
    }),
  },
  {
    id: "string.split",
    category: "string",
    name: "$dms_automation.types.string.split.name",
    description: "$dms_automation.types.string.split.description",
    icon: "i-ph-scissors",
    inputSchema: {
      type: "object",
      properties: { s: strProp, separator: { type: "string", default: "," } },
    },
    outputSchema: { type: "object", properties: { result: resultArr } },
    evaluate: ({ s, separator }: { s: DataValue; separator: DataValue }) => {
      return { result: pieces(inputText(s), inputText(separator, ",")) };
    },
  },
  {
    id: "string.replace",
    category: "string",
    name: "$dms_automation.types.string.replace.name",
    description: "$dms_automation.types.string.replace.description",
    icon: "i-ph-pencil-simple",
    inputSchema: {
      type: "object",
      properties: { s: strProp, search: strProp, replacement: strProp },
    },
    outputSchema: { type: "object", properties: { result: resultStr } },
    evaluate: ({
      s,
      search,
      replacement,
    }: {
      s: DataValue;
      search: DataValue;
      replacement: DataValue;
    }) => {
      return {
        result: pieces(inputText(s), inputText(search)).join(
          inputText(replacement),
        ),
      };
    },
  },
  {
    id: "string.includes",
    category: "string",
    name: "$dms_automation.types.string.includes.name",
    description: "$dms_automation.types.string.includes.description",
    icon: "i-ph-magnifying-glass",
    inputSchema: {
      type: "object",
      properties: { s: strProp, search: strProp },
    },
    outputSchema: { type: "object", properties: { result: resultBool } },
    evaluate: ({ s, search }: { s: DataValue; search: DataValue }) => {
      return { result: inputText(s).includes(inputText(search)) };
    },
  },
];
