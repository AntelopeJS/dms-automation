import {
  type GraphNode,
  type GroupNode,
  type GroupPort,
  isGroupNode,
  type ProcedureGraph,
  walkNodesRecursive,
} from "../types/graph";

export interface TemplateCache {
  get(
    id: string,
  ): { subgraph: ProcedureGraph; ports?: GroupPort[] } | undefined;
}

/**
 * The most nodes and edges the groups of one graph place in it. Templates can
 * place each other, so a few small ones can stand for millions of nodes.
 */
export const MAX_PLACED_PARTS = 10_000;

export function resolveSubgraph(
  node: GroupNode,
  templateCache: TemplateCache,
): ProcedureGraph {
  if (node.templateId) {
    const t = templateCache.get(node.templateId);
    if (!t) throw new Error(`template ${node.templateId} not found`);
    return t.subgraph;
  }
  if (!node.subgraph)
    throw new Error(`local group ${node.id} missing subgraph`);
  return node.subgraph;
}

/** A node met by `walkPlacedNodes`, and where it sits in the walked graph. */
export interface PlacedNode {
  node: GraphNode;
  /**
   * The local groups entered to reach it, outermost first. Inside a template
   * instance, the groups leading to that instance: the walked graph stores
   * nothing deeper.
   */
  groups: GroupNode[];
  /** The outermost template instance the node sits in, if any. */
  viaTemplate?: GroupNode;
}

/**
 * Depth-first walk of every node of a graph, entering local groups like
 * `walkNodesRecursive` and, unlike it, template instances too, through
 * `templateCache`. A missing template, or one already entered on the way
 * (a reference cycle), is not entered. Nor is any once the templates gave
 * `MAX_PLACED_PARTS` nodes: the graph is then past what a run accepts.
 */
export function* walkPlacedNodes(
  graph: ProcedureGraph,
  templateCache: TemplateCache,
): Iterable<PlacedNode> {
  const walk = { templateCache, templateNodes: 0 };
  yield* walkPlaced(graph, walk, [], undefined, new Set());
}

/** One `walkPlacedNodes` call. */
interface PlacedWalk {
  templateCache: TemplateCache;
  /** The nodes reached inside template instances so far. */
  templateNodes: number;
}

function* walkPlaced(
  graph: ProcedureGraph,
  walk: PlacedWalk,
  groups: GroupNode[],
  viaTemplate: GroupNode | undefined,
  enteredTemplates: ReadonlySet<string>,
): Iterable<PlacedNode> {
  for (const node of graph.nodes ?? []) {
    if (viaTemplate) walk.templateNodes++;
    yield { node, groups, viaTemplate };
    if (!isGroupNode(node)) continue;
    if (node.templateId) {
      const template = walk.templateCache.get(node.templateId);
      if (!template || enteredTemplates.has(node.templateId)) continue;
      if (walk.templateNodes >= MAX_PLACED_PARTS) continue;
      yield* walkPlaced(
        template.subgraph,
        walk,
        groups,
        viaTemplate ?? node,
        new Set([...enteredTemplates, node.templateId]),
      );
    } else if (node.subgraph) {
      yield* walkPlaced(
        node.subgraph,
        walk,
        viaTemplate ? groups : [...groups, node],
        viaTemplate,
        enteredTemplates,
      );
    }
  }
}

/**
 * Turn every instance of `template` in `graph`, nested local groups included,
 * into a local group holding its own copy of the template's subgraph, so the
 * graph no longer depends on it. A group without a label of its own keeps the
 * template's name, as the builder showed it. Mutates `graph`; returns how
 * many instances it turned.
 */
export function forkTemplateInstances(
  graph: ProcedureGraph,
  template: { _id: string; name: string; subgraph: ProcedureGraph },
): number {
  let forked = 0;
  for (const node of walkNodesRecursive(graph)) {
    if (!isGroupNode(node) || node.templateId !== template._id) continue;
    delete node.templateId;
    node.subgraph = structuredClone(template.subgraph);
    if (!node.label?.trim()) node.label = template.name;
    forked++;
  }
  return forked;
}
