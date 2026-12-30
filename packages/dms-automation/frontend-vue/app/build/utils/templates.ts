import type { GroupPort } from "../../composables/useGraphConnect";

export interface TemplateRow {
  _id: string;
  name: string;
  description: string;
  icon: string;
  ports: GroupPort[];
  subgraph: unknown;
  usageCount?: number;
  updated_at?: string;
}

export interface TemplateUsage {
  procedureId: string;
  nodeId: string;
  groupPath: string[];
}

interface TemplateNesting {
  templateId: string;
  nodeId: string;
  groupPath: string[];
}

export interface TemplateUsages {
  procedures: TemplateUsage[];
  templates: TemplateNesting[];
}

export interface ProcedureSummary {
  procedureId: string;
  name: string;
  status: "failing" | "degraded" | "healthy" | "paused" | "draft";
}

export interface UsageRow {
  kind: "procedure" | "template";
  id: string;
  first: TemplateUsage | TemplateNesting;
  count: number;
}

/** One line per procedure or template placing it, with how many times. */
export function usageRowsOf(usages: TemplateUsages): UsageRow[] {
  const rows = new Map<string, UsageRow>();
  const add = (
    kind: UsageRow["kind"],
    id: string,
    first: UsageRow["first"],
  ) => {
    const key = `${kind}:${id}`;
    const row = rows.get(key);
    if (row) row.count++;
    else rows.set(key, { kind, id, first, count: 1 });
  };
  for (const usage of usages.procedures)
    add("procedure", usage.procedureId, usage);
  for (const nesting of usages.templates)
    add("template", nesting.templateId, nesting);
  return [...rows.values()];
}

export function schemaTypeOf(p: GroupPort): string {
  if (p.kind !== "data") return "—";
  const type = p.schema?.type;
  return Array.isArray(type) ? type.join(" | ") : (type ?? "any");
}
