import type { DataNodeType } from "@antelopejs/interface-dms-automation";
import { type DataValue, textOf } from "../../../types/dataValue";
import { isObject, isPropertyBag } from "../../../types/guards";

const objProp = { type: "object", default: {} };
const pathProp = { type: "string", default: "" };
const anyVal = {};
const resultObj = { type: "object" };
const resultArrStr = { type: "array", items: { type: "string" } };
const resultArrAny = { type: "array" };

/** What defining a plain property takes, where an assignment of `__proto__` would set the prototype. */
const OWN_DATA = { writable: true, enumerable: true, configurable: true };

function pathText(path: DataValue): string {
  return textOf(path ?? "");
}

function fieldOf(obj: DataValue, key: string): DataValue {
  return isPropertyBag(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function getPath(obj: DataValue, path: string): DataValue {
  if (!path) return obj;
  return path.split(".").reduce(fieldOf, obj) ?? null;
}

/**
 * A copy of `value` to set `key` on. A list stays one when `key` is one of its
 * items or the next: any other key would leave a hole, or not be an item.
 */
function copyToSet(value: DataValue, key: string) {
  if (
    Array.isArray(value) &&
    /^\d+$/.test(key) &&
    (Object.hasOwn(value, key) || key === String(value.length))
  ) {
    return [...value];
  }
  return isPropertyBag(value) ? { ...value } : {};
}

function setPath(obj: DataValue, path: string, value: DataValue): DataValue {
  if (!path) return isPropertyBag(obj) ? { ...obj } : {};
  const [first = "", ...below] = path.split(".");
  const base = copyToSet(obj, first);
  let cur = base;
  let key = first;
  for (const k of below) {
    const next = copyToSet(fieldOf(cur, key), k);
    Object.defineProperty(cur, key, { ...OWN_DATA, value: next });
    cur = next;
    key = k;
  }
  Object.defineProperty(cur, key, { ...OWN_DATA, value });
  return base;
}

export const objectNodes: DataNodeType[] = [
  {
    id: "object.get",
    category: "object",
    name: "$dms_automation.types.object.get.name",
    description: "$dms_automation.types.object.get.description",
    icon: "i-ph-arrow-square-down",
    inputSchema: {
      type: "object",
      properties: { obj: objProp, path: pathProp },
    },
    outputSchema: { type: "object", properties: { result: anyVal } },
    evaluate: ({ obj, path }: { obj: DataValue; path: DataValue }) => {
      return { result: getPath(obj, pathText(path)) };
    },
  },
  {
    id: "object.set",
    category: "object",
    name: "$dms_automation.types.object.set.name",
    description: "$dms_automation.types.object.set.description",
    icon: "i-ph-arrow-square-up",
    inputSchema: {
      type: "object",
      properties: { obj: objProp, path: pathProp, value: anyVal },
    },
    outputSchema: { type: "object", properties: { result: resultObj } },
    evaluate: ({
      obj,
      path,
      value,
    }: {
      obj: DataValue;
      path: DataValue;
      value: DataValue;
    }) => {
      return { result: setPath(obj, pathText(path), value) };
    },
  },
  {
    id: "object.keys",
    category: "object",
    name: "$dms_automation.types.object.keys.name",
    description: "$dms_automation.types.object.keys.description",
    icon: "i-ph-list",
    inputSchema: { type: "object", properties: { obj: objProp } },
    outputSchema: { type: "object", properties: { result: resultArrStr } },
    evaluate: ({ obj }: { obj: unknown }) => {
      return {
        result: isObject(obj) ? Object.keys(obj) : [],
      };
    },
  },
  {
    id: "object.values",
    category: "object",
    name: "$dms_automation.types.object.values.name",
    description: "$dms_automation.types.object.values.description",
    icon: "i-ph-list-bullets",
    inputSchema: { type: "object", properties: { obj: objProp } },
    outputSchema: { type: "object", properties: { result: resultArrAny } },
    evaluate: ({ obj }: { obj: unknown }) => {
      return {
        result: isObject(obj) ? Object.values(obj) : [],
      };
    },
  },
  {
    id: "object.merge",
    category: "object",
    name: "$dms_automation.types.object.merge.name",
    description: "$dms_automation.types.object.merge.description",
    icon: "i-ph-stack",
    inputSchema: { type: "object", properties: { a: objProp, b: objProp } },
    outputSchema: { type: "object", properties: { result: resultObj } },
    evaluate: ({ a, b }: { a: DataValue; b: DataValue }) => {
      const ao = isPropertyBag(a) ? { ...a } : {};
      const bo = isPropertyBag(b) ? { ...b } : {};
      return { result: { ...ao, ...bo } };
    },
  },
];
