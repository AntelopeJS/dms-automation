import { HTTPResult } from "@antelopejs/interface-api";
import { GetModel } from "@antelopejs/interface-database-decorators";
import type {
  ActionType,
  DataNodeType,
  TriggerType,
} from "@antelopejs/interface-dms-automation";
import { z } from "zod";
import { TypeSwitchModel } from "../db/models/type_switch.model";
import type { SwitchableKind } from "../db/tables/type_switch.table";
import {
  actionTypeOrigin,
  dataNodeTypeOrigin,
  triggerTypeOrigin,
} from "../runtime/typeOrigin";
import { subscriptions } from "../runtime/subscriptions";
import { disabledIds } from "../runtime/typeSwitches";
import { DATABASE_NAME } from "../types/constants";
import { parseBody } from "./requests";
import type { DataValue } from "../types/dataValue";

/** The body of a type-config PUT endpoint (action-types, trigger-types). */
const configBodySchema = z.object({ enabled: z.boolean() });

/** The types of one kind as the library lists them, each with its switch. */
export async function listWithSwitches<T extends { id: string }, S>(
  kind: SwitchableKind,
  types: readonly T[],
  serialize: (type: T) => S,
): Promise<(S & { enabled: boolean })[]> {
  const switches = await GetModel(TypeSwitchModel, DATABASE_NAME).getAll();
  const off = disabledIds(switches, kind);
  return types.map((type) => ({
    ...serialize(type),
    enabled: !off.has(type.id),
  }));
}

/**
 * Switch a registered type on or off (`PUT /:id/config`).
 *
 * The switch takes effect on the next reconcile: run it now, here and on
 * every peer, so a disabled trigger type stops firing at once.
 */
export async function switchType(
  kind: SwitchableKind,
  type: ActionType | TriggerType | undefined,
  id: string,
  body: DataValue,
): Promise<{ id: string }> {
  if (!type) throw new HTTPResult(404, { error: `type "${id}" not found` });
  const { enabled } = parseBody(configBodySchema, body);
  await GetModel(TypeSwitchModel, DATABASE_NAME).setEnabled(kind, id, enabled);
  await subscriptions.onProcedureChange();
  return { id };
}

/**
 * Serialize a type-registry entry for the editor: strip the runtime function
 * field(s) — metadata only, no method bodies serialized as `{}` — and attach
 * the registering module (see runtime/typeOrigin), so the three list
 * endpoints (action-types, trigger-types, data-node-types) share one wire
 * shape and none ships a type without its origin.
 */
function strip<T extends object, K extends keyof T>(
  value: T,
  ...keys: K[]
): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) Reflect.deleteProperty(copy, key);
  return copy;
}

export function serializeAction(a: ActionType) {
  return { ...strip(a, "execute"), ...actionTypeOrigin(a.id) };
}

export function serializeTrigger(t: TriggerType) {
  return { ...strip(t, "activate", "deactivate"), ...triggerTypeOrigin(t.id) };
}

export function serializeDataNode(d: DataNodeType) {
  return { ...strip(d, "evaluate"), ...dataNodeTypeOrigin(d.id) };
}
