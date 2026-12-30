import {
  ownProperty,
  schemaFromKind,
  type DataEdge,
  type GroupPort,
  type JsonSchema,
  type ProcedureGraph,
  type TriggerEdge,
  type TypeCatalog,
} from "../../../composables/useGraphConnect";
import { newId } from "../../../utils/automation";

/**
 * `desired`, or the first free `desired-2`, `desired-3`… among the `taken`
 * names of one (kind, direction), which this reserves the result in. The user
 * can rename a port later in the GroupPortEditor.
 */
function uniqueName(desired: string, taken: Set<string>): string {
  if (!taken.has(desired)) {
    taken.add(desired);
    return desired;
  }
  let i = 2;
  while (taken.has(`${desired}-${i}`)) i++;
  const final = `${desired}-${i}`;
  taken.add(final);
  return final;
}

export interface NewGroupPlan {
  groupId: string;
  groupPorts: GroupPort[];
  /** The input sentinel's id, generated up front so the inner edges reference it; the caller installs the sentinel under it. */
  groupInputId: string;
  /** The output sentinel's id, generated up front like `groupInputId`. */
  groupOutputId: string;
  /** Trigger edges to add to the outer graph, replacing the cut ones. */
  outerTriggerEdges: TriggerEdge[];
  /** Data edges to add to the outer graph, replacing the cut ones. */
  outerDataEdges: DataEdge[];
  /** Trigger edges inside the new subgraph, joining the sentinels to the inner ends of the cut edges. */
  innerTriggerEdges: TriggerEdge[];
  /** Data edges inside the new subgraph, joining the sentinels to the inner ends of the cut edges. */
  innerDataEdges: DataEdge[];
}

/** The schema of one data port of a node, on one side; `group` carries its ports on the node itself, not in the kind registry. */
function findSchemaForDataPort(
  g: ProcedureGraph,
  catalog: TypeCatalog,
  nodeId: string,
  port: string,
  direction: "in" | "out",
): JsonSchema | undefined {
  const node = g.nodes.find((n) => n.id === nodeId);
  if (!node) return undefined;
  if (node.kind === "group")
    return (node.ports ?? []).find(
      (p) => p.kind === "data" && p.direction === direction && p.name === port,
    )?.schema;
  return ownProperty(
    schemaFromKind(node, catalog, direction)?.properties,
    port,
  );
}

/** Each (kind, direction) has its own set, so a data-in "input" and a data-out "output" coexist. */
interface TakenPorts {
  dataIn: Set<string>;
  dataOut: Set<string>;
  triggerIn: Set<string>;
  triggerOut: Set<string>;
}

/**
 * A trigger edge from inside the selection to outside becomes a trigger-out
 * port, the group node's `from.branch` being the port name. The "main" default
 * for non-branching cuts is intentional: the GroupNode / sentinel renderers
 * place a trigger port named "main" on the title bar (mirroring ordinary
 * trigger/action nodes), so a group wrapping a linear flow looks just like a
 * single action. Branch-labeled ports (if.then, switch.<case>, …) render in
 * the body.
 */
function planTriggerOut(
  plan: NewGroupPlan,
  taken: Set<string>,
  e: TriggerEdge,
): void {
  const name = uniqueName(e.from.branch || "main", taken);
  plan.groupPorts.push({ kind: "trigger", direction: "out", name });
  plan.outerTriggerEdges.push({
    id: newId(),
    from: { node: plan.groupId, branch: name },
    to: { ...e.to },
  });
  plan.innerTriggerEdges.push({
    id: newId(),
    from: { node: e.from.node, branch: e.from.branch },
    to: { node: plan.groupOutputId, branch: name },
  });
}

/** A trigger edge from outside to inside becomes a trigger-in port, named on `to.branch` outside and on `from.branch` of the groupInput inside. */
function planTriggerIn(
  plan: NewGroupPlan,
  taken: Set<string>,
  e: TriggerEdge,
): void {
  const name = uniqueName(e.from.branch || "main", taken);
  plan.groupPorts.push({ kind: "trigger", direction: "in", name });
  plan.outerTriggerEdges.push({
    id: newId(),
    from: { node: e.from.node, branch: e.from.branch },
    to: { node: plan.groupId, branch: name },
  });
  plan.innerTriggerEdges.push({
    id: newId(),
    from: { node: plan.groupInputId, branch: name },
    to: { ...e.to },
  });
}

function planDataOut(
  plan: NewGroupPlan,
  taken: Set<string>,
  e: DataEdge,
  g: ProcedureGraph,
  catalog: TypeCatalog,
): void {
  const name = uniqueName(e.from.port, taken);
  plan.groupPorts.push({
    kind: "data",
    direction: "out",
    name,
    schema: findSchemaForDataPort(g, catalog, e.from.node, e.from.port, "out"),
  });
  plan.outerDataEdges.push({
    id: newId(),
    from: { node: plan.groupId, port: name },
    to: { node: e.to.node, field: e.to.field },
  });
  plan.innerDataEdges.push({
    id: newId(),
    from: { node: e.from.node, port: e.from.port },
    to: { node: plan.groupOutputId, field: name },
  });
}

function planDataIn(
  plan: NewGroupPlan,
  taken: Set<string>,
  e: DataEdge,
  g: ProcedureGraph,
  catalog: TypeCatalog,
): void {
  const name = uniqueName(e.to.field, taken);
  plan.groupPorts.push({
    kind: "data",
    direction: "in",
    name,
    schema: findSchemaForDataPort(g, catalog, e.to.node, e.to.field, "in"),
  });
  plan.outerDataEdges.push({
    id: newId(),
    from: { node: e.from.node, port: e.from.port },
    to: { node: plan.groupId, field: name },
  });
  plan.innerDataEdges.push({
    id: newId(),
    from: { node: plan.groupInputId, port: name },
    to: { node: e.to.node, field: e.to.field },
  });
}

/**
 * The plan to wrap `selection` in a group: each edge cut by the selection
 * becomes a port of the group, an outer edge to the group node and an inner
 * edge from or to a sentinel.
 */
export function planNewGroup(
  g: ProcedureGraph,
  selection: Set<string>,
  groupId: string,
  catalog: TypeCatalog,
): NewGroupPlan {
  const plan: NewGroupPlan = {
    groupId,
    groupPorts: [],
    groupInputId: newId(),
    groupOutputId: newId(),
    outerTriggerEdges: [],
    outerDataEdges: [],
    innerTriggerEdges: [],
    innerDataEdges: [],
  };
  const taken: TakenPorts = {
    dataIn: new Set<string>(),
    dataOut: new Set<string>(),
    triggerIn: new Set<string>(),
    triggerOut: new Set<string>(),
  };

  for (const e of g.triggerEdges) {
    const fromIn = selection.has(e.from.node);
    const toIn = selection.has(e.to.node);
    if (fromIn === toIn) continue;
    if (fromIn) planTriggerOut(plan, taken.triggerOut, e);
    else planTriggerIn(plan, taken.triggerIn, e);
  }

  for (const e of g.dataEdges) {
    const fromIn = selection.has(e.from.node);
    const toIn = selection.has(e.to.node);
    if (fromIn === toIn) continue;
    if (fromIn) planDataOut(plan, taken.dataOut, e, g, catalog);
    else planDataIn(plan, taken.dataIn, e, g, catalog);
  }

  return plan;
}
