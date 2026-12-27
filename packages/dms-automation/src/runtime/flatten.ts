import {
  type GroupNode,
  isGroupNode,
  type ProcedureGraph,
  triggerEdgeEnd,
} from "../types/graph";
import { topLevel } from "./describe";
import { MAX_PLACED_DEPTH, placedTooMany } from "./placedParts";
import {
  MAX_PLACED_PARTS,
  resolveSubgraph,
  type TemplateCache,
} from "./resolveSubgraph";
import { MAIN_PORT } from "./subwalk";
import { dataCycleOf } from "./validate";

function placesTooMany(): Error {
  return new Error(
    `the groups and templates place more than the ${MAX_PLACED_PARTS} nodes and edges allowed`,
  );
}

/**
 * Recursively rewrite a ProcedureGraph by inlining every group node into
 * its parent: inner non-sentinel nodes get prefixed ids, internal inner
 * edges get re-emitted with prefixed endpoints, and every outer edge that
 * touched a group's boundary is rewired to point directly at the inner
 * node(s) that produce / consume it.
 *
 * The output graph contains no `group` / `groupInput` / `groupOutput`
 * nodes, so the executor never has to special-case them. Groups remain a
 * pure editor-time organization tool.
 *
 * Nested groups are handled by flattening bottom-up: each group's
 * subgraph is recursively flattened before that group is inlined into
 * its parent, so prefixes compose (`<outerId>__<innerId>__<leafId>`).
 *
 * Templates are resolved via `templateCache`, same as before — a template
 * instance's `subgraph` is fetched from the cache and then flattened
 * identically to a local-subgraph group.
 *
 * Throws when the groups place more than `MAX_PLACED_PARTS` nodes and edges.
 */
export function flattenGroups(
  graph: ProcedureGraph,
  templateCache?: TemplateCache,
): ProcedureGraph {
  if (placedTooMany(graph, templateCache)) throw placesTooMany();
  return flattenInner(graph, templateCache, 0);
}

/**
 * The nodes of `graph` whose data feeds itself through a group or a template,
 * which only the expanded graph shows. A graph that cannot be expanded has
 * another problem to report, and none here.
 */
export function dataCycleThroughGroups(
  graph: ProcedureGraph,
  templateCache?: TemplateCache,
): string[] {
  if (!graph.nodes.some(isGroupNode)) return [];
  let flat: ProcedureGraph;
  try {
    flat = flattenGroups(graph, templateCache);
  } catch {
    return [];
  }
  return [...new Set(dataCycleOf(flat).map(topLevel))];
}

interface Expansion {
  flatInner: ProcedureGraph;
  groupInputId: string;
  groupOutputId: string;
  prefix: string;
}

/** One end of an edge of either kind: a trigger edge may name no port. */
interface End<P> {
  node: string;
  port: P;
}

/** An edge of either kind, its ports named alike. */
interface Link<P> {
  id: string;
  from: End<P>;
  to: End<P>;
}

type TriggerPort = string | undefined;

const triggerLinks = (graph: ProcedureGraph): Link<TriggerPort>[] =>
  graph.triggerEdges.map(({ id, from, to }) => ({
    id,
    from: { node: from.node, port: from.branch },
    to: { node: to.node, port: to.branch },
  }));

const dataLinks = (graph: ProcedureGraph): Link<string>[] =>
  graph.dataEdges.map(({ id, from, to }) => ({
    id,
    from: { node: from.node, port: from.port },
    to: { node: to.node, port: to.field },
  }));

/**
 * Pass 1: walk nodes. Non-group nodes pass through; group nodes get their
 * subgraph recursively flattened and their inner non-sentinel nodes
 * added with prefixed ids. Sentinel nodes are dropped — outer edges
 * touching the group boundary are rewritten in Pass 2.
 *
 * Pass 2: rewrite outer edges. For each outer edge, compute the
 * effective source(s) and target(s) by expanding group endpoints, then
 * emit the cartesian product. Outer edges with neither endpoint a group
 * pass through unchanged.
 */
function flattenInner(
  graph: ProcedureGraph,
  templateCache: TemplateCache | undefined,
  depth: number,
): ProcedureGraph {
  if (depth >= MAX_PLACED_DEPTH) {
    throw new Error(
      `flatten depth exceeded (>${MAX_PLACED_DEPTH}); likely a template reference cycle`,
    );
  }

  const result: ProcedureGraph = {
    nodes: [],
    triggerEdges: [],
    dataEdges: [],
  };

  const expansions = new Map<string, Expansion>();

  for (const node of graph.nodes) {
    if (!isGroupNode(node)) {
      result.nodes.push(node);
      continue;
    }
    expandGroupNode(node, templateCache, depth, result, expansions);
  }

  for (const { id, from, to } of rewired(graph, expansions, triggerLinks)) {
    result.triggerEdges.push({
      id,
      from: triggerEdgeEnd(from.node, from.port),
      to: triggerEdgeEnd(to.node, to.port),
    });
  }
  for (const { id, from, to } of rewired(graph, expansions, dataLinks)) {
    result.dataEdges.push({ id, from, to: { node: to.node, field: to.port } });
  }

  return result;
}

/**
 * Flattens one group node into `result` and records how it was expanded, so
 * Pass 2 can rewrite the outer edges that touch its boundary.
 *
 * The group's own sentinel nodes are dropped and its inner nodes re-emitted
 * under a `<groupId>__` prefix. Inner edges are emitted here only when neither
 * endpoint is a sentinel: the sentinel-touching ones carry the boundary and are
 * consumed by the outer-edge rewrite instead.
 */
function expandGroupNode(
  groupNode: GroupNode,
  templateCache: TemplateCache | undefined,
  depth: number,
  result: ProcedureGraph,
  expansions: Map<string, Expansion>,
): void {
  const subgraph = resolveSubgraph(
    groupNode,
    templateCache ?? { get: () => undefined },
  );
  const flatInner = flattenInner(subgraph, templateCache, depth + 1);

  const giNode = flatInner.nodes.find((n) => n.kind === "groupInput");
  const goNode = flatInner.nodes.find((n) => n.kind === "groupOutput");
  if (!giNode) {
    throw new Error(
      `flatten: group "${groupNode.id}" subgraph missing groupInput sentinel`,
    );
  }
  if (!goNode) {
    throw new Error(
      `flatten: group "${groupNode.id}" subgraph missing groupOutput sentinel`,
    );
  }

  const prefix = `${groupNode.id}__`;
  const touchesSentinel = (nodeId: string): boolean =>
    nodeId === giNode.id || nodeId === goNode.id;

  for (const inner of flatInner.nodes) {
    if (inner.kind === "groupInput" || inner.kind === "groupOutput") continue;
    result.nodes.push({ ...inner, id: prefix + inner.id });
  }

  for (const e of flatInner.triggerEdges) {
    if (touchesSentinel(e.from.node) || touchesSentinel(e.to.node)) continue;
    result.triggerEdges.push({
      id: prefix + e.id,
      from: triggerEdgeEnd(prefix + e.from.node, e.from.branch),
      to: triggerEdgeEnd(prefix + e.to.node, e.to.branch),
    });
  }

  for (const e of flatInner.dataEdges) {
    if (touchesSentinel(e.from.node) || touchesSentinel(e.to.node)) continue;
    result.dataEdges.push({
      id: prefix + e.id,
      from: { node: prefix + e.from.node, port: e.from.port },
      to: { node: prefix + e.to.node, field: e.to.field },
    });
  }

  expansions.set(groupNode.id, {
    flatInner,
    groupInputId: giNode.id,
    groupOutputId: goNode.id,
    prefix,
  });
}

/** The edges of one kind at one level, with those of the groups it holds. */
interface Level<P> {
  links: Link<P>[];
  groups: Map<string, Expansion & { links: Link<P>[] }>;
}

/** A trigger edge that names no port goes through the main one. */
const isAt = (end: End<TriggerPort>, node: string, port: TriggerPort) =>
  end.node === node && (end.port ?? MAIN_PORT) === (port ?? MAIN_PORT);

/**
 * The inner ends that feed what leaves by `end`, itself when it is no group's.
 *
 * A group wired straight from its input to its output feeds nothing itself:
 * what enters that input leaves by the output, so the walk goes on from the
 * outer edges into it. `seen` ends a loop of such groups.
 */
function sourcesOf<P extends TriggerPort>(
  end: End<P>,
  level: Level<P>,
  seen = new Set<string>(),
): End<P>[] {
  const group = level.groups.get(end.node);
  if (!group) return [end];
  const key = JSON.stringify([end.node, end.port ?? MAIN_PORT]);
  if (seen.has(key)) return [];
  seen.add(key);
  return group.links
    .filter((inner) => isAt(inner.to, group.groupOutputId, end.port))
    .flatMap(({ from }) =>
      from.node === group.groupInputId
        ? level.links
            .filter((outer) => isAt(outer.to, end.node, from.port))
            .flatMap((outer) => sourcesOf(outer.from, level, seen))
        : [{ node: group.prefix + from.node, port: from.port }],
    );
}

/**
 * The inner ends that read what enters by `end`, itself when it is no group's.
 * A wire straight to the group's output is left to `sourcesOf`.
 */
function targetsOf<P extends TriggerPort>(
  end: End<P>,
  level: Level<P>,
): End<P>[] {
  const group = level.groups.get(end.node);
  if (!group) return [end];
  return group.links
    .filter((inner) => isAt(inner.from, group.groupInputId, end.port))
    .filter((inner) => inner.to.node !== group.groupOutputId)
    .map(({ to }) => ({ node: group.prefix + to.node, port: to.port }));
}

/**
 * The outer edges of one kind, each from every source to every target its
 * ends stand for. Straight-through groups can multiply edges past what
 * `placedTooMany` counted, so the limit is checked again before they are made.
 */
function* rewired<P extends TriggerPort>(
  graph: ProcedureGraph,
  expansions: ReadonlyMap<string, Expansion>,
  linksOf: (graph: ProcedureGraph) => Link<P>[],
): Iterable<Link<P>> {
  const links = linksOf(graph);
  const groups = new Map(
    [...expansions].map(([id, expansion]) => [
      id,
      { ...expansion, links: linksOf(expansion.flatInner) },
    ]),
  );
  const level = { links, groups };
  let count = 0;
  for (const link of links) {
    if (!groups.has(link.from.node) && !groups.has(link.to.node)) {
      count += 1;
      yield link;
      continue;
    }
    const sources = sourcesOf(link.from, level);
    const targets = targetsOf(link.to, level);
    count += sources.length * targets.length;
    if (count - links.length > MAX_PLACED_PARTS) throw placesTooMany();
    let copy = 0;
    for (const from of sources) {
      for (const to of targets) {
        yield { id: `${link.id}__${copy++}`, from, to };
      }
    }
  }
}
