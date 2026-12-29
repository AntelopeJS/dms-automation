import type { JsonSchema } from "@antelopejs/interface-dms-automation";

/** The `properties` of a node's JSON Schema, by property name. */
export function propertiesOf(
  schema: JsonSchema | undefined,
): Record<string, JsonSchema> {
  return schema?.properties ?? {};
}
