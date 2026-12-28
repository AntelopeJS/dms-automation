import { BasicDataModel } from "@antelopejs/interface-database-decorators";
import {
  type TemplateCache,
  walkPlacedNodes,
} from "../../runtime/resolveSubgraph";
import {
  type GroupPort,
  isGroupPort,
  isTemplateInstance,
  parseGraph,
  type ProcedureGraph,
  type TemplateInstanceNode,
} from "../../types/graph";
import {
  AutomationTemplate,
  automationTemplatesTableName,
} from "../tables/automation_template.table";
import { parsedProcedures } from "./parsed_procedures.model";

/**
 * Hydrated template row — `ports` and `subgraph` are parsed from the raw JSON
 * strings stored on the table. Everything else mirrors the table shape.
 */
export interface AutomationTemplateRow {
  _id: string;
  name: string;
  description: string;
  icon: string;
  ports: GroupPort[];
  subgraph: ProcedureGraph;
  created_at: Date;
  updated_at: Date;
}

/** What placing a template takes, the id first. */
export const PLACING_FIELDS = [
  "_id",
  "name",
  "icon",
  "ports",
] as const satisfies readonly (keyof AutomationTemplateRow)[];

type PlaceableTemplate = Pick<
  AutomationTemplateRow,
  (typeof PLACING_FIELDS)[number]
>;

/** A single group-node usage of a template, located by a procedure scan. */
export type TemplateUsage = {
  procedureId: string;
  nodeId: string;
  /** Ids of the local groups the node sits in, outermost first. */
  groupPath: string[];
};

/** A group node placing a template inside another template's graph. */
export type TemplateNesting = {
  /** The template whose graph places it. */
  templateId: string;
  nodeId: string;
  /** Ids of the local groups the node sits in, outermost first. */
  groupPath: string[];
};

/** A template instance of a stored graph, and the local groups around it. */
export interface PlacedInstance {
  node: TemplateInstanceNode;
  groupPath: string[];
}

/** Enters no template: a stored graph only holds references to them. */
const NO_TEMPLATES: TemplateCache = { get: () => undefined };

/**
 * Every template instance of a stored graph, inside nested local groups too.
 * Instances inside an instance are the referenced template's own, not this
 * graph's.
 */
export function* templateInstancesOf(
  graph: ProcedureGraph,
): Iterable<PlacedInstance> {
  for (const { node, groups } of walkPlacedNodes(graph, NO_TEMPLATES)) {
    if (!isTemplateInstance(node)) continue;
    yield {
      node,
      groupPath: groups.map((g) => g.id),
    };
  }
}

/** Fields accepted when creating a template. */
export interface CreateTemplateInput {
  name: string;
  description?: string;
  icon?: string;
  ports: GroupPort[];
  subgraph: ProcedureGraph;
}

/** Patch accepted when updating a template (any subset of the mutable fields). */
export type UpdateTemplatePatch = Partial<{
  name: string;
  description: string;
  icon: string;
  ports: GroupPort[];
  subgraph: ProcedureGraph;
}>;

function parsePorts(json: string): GroupPort[] {
  try {
    const parsed: unknown = json ? JSON.parse(json) : [];
    return Array.isArray(parsed) && parsed.every(isGroupPort) ? parsed : [];
  } catch {
    return [];
  }
}

function parseRow(row: AutomationTemplate): AutomationTemplateRow {
  let subgraph: ProcedureGraph = {
    nodes: [],
    triggerEdges: [],
    dataEdges: [],
  };
  try {
    subgraph = row.subgraph
      ? parseGraph(row.subgraph)
      : { nodes: [], triggerEdges: [], dataEdges: [] };
  } catch {
    subgraph = { nodes: [], triggerEdges: [], dataEdges: [] };
  }
  return {
    _id: row._id,
    name: row.name,
    description: row.description ?? "",
    icon: row.icon ?? "",
    ports: parsePorts(row.ports),
    subgraph,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class AutomationTemplateModel extends BasicDataModel(
  AutomationTemplate,
  automationTemplatesTableName,
) {
  /** Every template, by name by default. */
  async listAll(
    [field, direction]:
      | readonly ["name", "asc"]
      | readonly ["updated_at", "desc"] = ["name", "asc"],
  ): Promise<AutomationTemplateRow[]> {
    return (await this.table.orderBy(field, direction).run()).map(parseRow);
  }

  /** What placing each template takes, the last edited first, no graph read. */
  async listPlaceable(): Promise<PlaceableTemplate[]> {
    const rows = await this.table
      .orderBy("updated_at", "desc")
      .pluck(...PLACING_FIELDS)
      .run();
    return rows.map((row) => ({
      ...row,
      icon: row.icon ?? "",
      ports: parsePorts(row.ports),
    }));
  }

  async getById(id: string): Promise<AutomationTemplateRow | undefined> {
    const row = await this.get(id);
    if (!row) return undefined;
    return parseRow(row);
  }

  async create(input: CreateTemplateInput): Promise<AutomationTemplateRow> {
    const now = new Date();
    const ids = await this.insert({
      name: input.name,
      description: input.description ?? "",
      icon: input.icon ?? "",
      ports: JSON.stringify(input.ports),
      subgraph: JSON.stringify(input.subgraph),
      created_at: now,
      updated_at: now,
    });
    const id = ids[0];
    if (!id) {
      throw new Error("automation_template insert returned no id");
    }
    const created = await this.get(id);
    if (!created) {
      throw new Error(`automation_template ${id} not found after insert`);
    }
    return parseRow(created);
  }

  /**
   * Apply `patch`, with `expected` only while the template was last written at
   * that time: of two saves made on the same read, the second finds it moved
   * on, and gets `undefined`.
   */
  async updateById(
    id: string,
    patch: UpdateTemplatePatch,
    expected?: Date,
  ): Promise<AutomationTemplateRow | undefined> {
    const updateObj = {
      updated_at: new Date(),
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && {
        description: patch.description,
      }),
      ...(patch.icon !== undefined && { icon: patch.icon }),
      ...(patch.ports !== undefined && { ports: JSON.stringify(patch.ports) }),
      ...(patch.subgraph !== undefined && {
        subgraph: JSON.stringify(patch.subgraph),
      }),
    };

    if (expected) {
      const written = await this.table
        .filter((doc) =>
          doc.key("_id").eq(id).and(doc.key("updated_at").eq(expected)),
        )
        .update(updateObj)
        .run();
      if (written === 0) return undefined;
    } else {
      await this.update(id, updateObj);
    }
    const updated = await this.get(id);
    if (!updated) {
      throw new Error(`automation_template ${id} not found after update`);
    }
    return parseRow(updated);
  }

  async deleteById(id: string): Promise<void> {
    await this.delete(id);
  }

  /**
   * Scan every procedure and locate group nodes whose `templateId` matches.
   * Walks subgraphs recursively so a template instance nested inside a local
   * group is still discovered as a usage. The procedures come by name.
   */
  async findUsages(templateId: string): Promise<TemplateUsage[]> {
    const out: TemplateUsage[] = [];
    for (const { procedure, graph } of await parsedProcedures([
      "name",
      "asc",
    ])) {
      if (!graph) continue;
      for (const { node, groupPath } of templateInstancesOf(graph)) {
        if (node.templateId === templateId) {
          const procedureId = procedure._id;
          out.push({ procedureId, nodeId: node.id, groupPath });
        }
      }
    }
    return out;
  }

  /**
   * The other templates whose graph places `templateId`: deleting it must
   * fork those instances too, or every procedure using them breaks. They come
   * by name.
   */
  async findNestings(templateId: string): Promise<TemplateNesting[]> {
    const out: TemplateNesting[] = [];
    for (const t of await this.listAll()) {
      for (const { node, groupPath } of templateInstancesOf(t.subgraph)) {
        if (node.templateId === templateId) {
          out.push({ templateId: t._id, nodeId: node.id, groupPath });
        }
      }
    }
    return out;
  }
}
