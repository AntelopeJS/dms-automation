import { Logging } from "@antelopejs/interface-core/logging";
import { GetModel } from "@antelopejs/interface-database-decorators";
import {
  AutomationTemplateModel,
  type AutomationTemplateRow,
} from "../db/models/automation_template.model";
import { ProcedureModel } from "../db/models/procedure.model";
import type { Procedure } from "../db/tables/procedure.table";
import { DATABASE_NAME } from "../types/constants";
import {
  type GraphNode,
  isGroupNode,
  parseGraph,
  type ProcedureGraph,
  walkNodesRecursive,
} from "../types/graph";
import { labelOf } from "./describe";
import { templateIssues } from "./templateIssues";
import { validateGraph } from "./validate";

/** The next version of a procedure: its graph, as runs see it, changed. */
function nextVersion(procedure: Procedure): number {
  return procedure.version + 1;
}

/** The procedures that run a template: placed in them, or in a template they place. */
async function usingProcedureIds(templateId: string): Promise<Set<string>> {
  const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
  const reached = new Set([templateId]);
  const procedureIds = new Set<string>();
  for (const id of reached) {
    for (const { procedureId } of await templateModel.findUsages(id)) {
      procedureIds.add(procedureId);
    }
    for (const nesting of await templateModel.findNestings(id)) {
      reached.add(nesting.templateId);
    }
  }
  return procedureIds;
}

/**
 * A template edit changes what the procedures placing it run: their version
 * moves on, so a run tells which graph it executed. Called once, by the
 * instance that took the edit, never by the peers replaying it.
 *
 * The runs of the previous graph now read as an older version.
 */
export async function bumpVersionOfUsages(templateId: string): Promise<void> {
  const procedureModel = GetModel(ProcedureModel, DATABASE_NAME);
  for (const id of await usingProcedureIds(templateId)) {
    const p = await procedureModel.get(id);
    if (!p) continue;
    await procedureModel.update(id, { version: nextVersion(p) });
  }
}

/** Whether a stored graph no longer runs with `templates`; a graph that cannot be read is logged and left alone. */
function isBroken(
  { _id, graph: stored }: Procedure,
  templates: ReadonlyMap<string, AutomationTemplateRow>,
): boolean {
  let graph: ProcedureGraph;
  try {
    graph = parseGraph(stored);
  } catch (err) {
    Logging.Error(
      `[dms-automation] template cascade: skipping procedure "${_id}" — graph JSON parse failed:`,
      err,
    );
    return false;
  }
  return (
    !validateGraph(graph).ok ||
    templateIssues(graph, templates).some((p) => p.severity === "error")
  );
}

/**
 * Disable a procedure whose graph is broken. One saved since it was read is
 * read and checked again: the save may have been validated with the template
 * as it was before.
 */
async function disableIfBroken(
  id: string,
  templates: ReadonlyMap<string, AutomationTemplateRow>,
): Promise<void> {
  const procedureModel = GetModel(ProcedureModel, DATABASE_NAME);
  for (;;) {
    const p = await procedureModel.get(id);
    if (!p?.enabled || !isBroken(p, templates)) return;
    const isDisabled = await procedureModel.updateAtRevision(id, p.revision, {
      enabled: false,
      revision: p.revision + 1,
      updated_at: new Date(),
    });
    if (isDisabled) return;
  }
}

/**
 * Re-validate every procedure that references `templateId`. If a procedure
 * fails validation, or is wired to a port the template no longer has, and is
 * currently enabled, disable it (so a broken template can't keep firing
 * trigger subscriptions against a graph that won't execute cleanly). Returns
 * whether any procedure uses the template: the caller then reconciles trigger
 * subscriptions.
 */
export async function disableInvalidUsages(
  templateId: string,
): Promise<boolean> {
  const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
  const procIds = await usingProcedureIds(templateId);
  if (procIds.size === 0) return false;
  const templates = new Map(
    (await templateModel.listAll()).map((t) => [t._id, t]),
  );
  for (const id of procIds) await disableIfBroken(id, templates);
  return true;
}

/**
 * The node `nodeId` of a stored graph, inside the local groups of
 * `groupPath` (outermost first) when given, else wherever it sits.
 */
function findNode(
  graph: ProcedureGraph,
  nodeId: string,
  groupPath?: readonly string[],
): GraphNode | undefined {
  if (!groupPath) {
    return [...walkNodesRecursive(graph)].find((n) => n.id === nodeId);
  }
  let level: ProcedureGraph | undefined = graph;
  for (const groupId of groupPath) {
    const group: GraphNode | undefined = level?.nodes.find(
      (n) => n.id === groupId,
    );
    level = group && isGroupNode(group) ? group.subgraph : undefined;
  }
  return level?.nodes.find((n) => n.id === nodeId);
}

/**
 * Turn the template instance `nodeId` of a procedure into a local group
 * holding a deep clone of `template`'s graph. A no-op when the node is gone
 * or already local.
 *
 * The local group keeps the template's name, unless it was given its own.
 *
 * The graph changed under any builder open on it: new version, new revision.
 */
export async function forkUsage(
  procedureId: string,
  nodeId: string,
  groupPath: readonly string[] | undefined,
  templateOf: (id: string) => AutomationTemplateRow | undefined,
): Promise<void> {
  const procedureModel = GetModel(ProcedureModel, DATABASE_NAME);
  const p = await procedureModel.get(procedureId);
  if (!p) return;
  let graph: ProcedureGraph;
  try {
    graph = parseGraph(p.graph);
  } catch {
    return;
  }
  const node = findNode(graph, nodeId, groupPath);
  if (!node || !isGroupNode(node) || !node.templateId) return;
  const tpl = templateOf(node.templateId);
  if (!tpl) return;
  delete node.templateId;
  node.subgraph = structuredClone(tpl.subgraph);
  if (!labelOf(node)) node.label = tpl.name;
  await procedureModel.update(procedureId, {
    graph: JSON.stringify(graph),
    version: nextVersion(p),
    revision: p.revision + 1,
    updated_at: new Date(),
  });
}
