import {
  dataLinks,
  isGroupNode,
  type Link,
  type ProcedureGraph,
  triggerLinks,
  type TriggerPort,
} from "../types/graph";
import {
  MAX_PLACED_PARTS,
  resolveSubgraph,
  type TemplateCache,
} from "./resolveSubgraph";
import { MAIN_PORT } from "./subwalk";

/**
 * The levels of groups a run enters. Template reference cycles are caught by
 * validateTemplate at save time; this is the runtime backstop.
 */
export const MAX_PLACED_DEPTH = 32;

/** Counts stop here: the first integer a sum can no longer tell apart. */
const UNCOUNTED = Number.MAX_SAFE_INTEGER + 1;

const upTo = (count: number) => Math.min(count, UNCOUNTED);

/** Edges of one kind, by the port of the group's boundary they pass. */
interface Boundary {
  entering: Map<string, number>;
  leaving: Map<string, number>;
}

const LINK_KINDS = ["trigger", "data"] as const;
type LinkKind = (typeof LINK_KINDS)[number];

/** What a group places in the graph that holds it. */
interface GroupParts {
  parts: number;
  /** False when a part of it could not be read: it places more than `parts`. */
  complete: boolean;
  boundary: Record<LinkKind, Boundary>;
}

const emptyGroup = (complete: boolean): GroupParts => ({
  parts: 0,
  complete,
  boundary: {
    trigger: { entering: new Map(), leaving: new Map() },
    data: { entering: new Map(), leaving: new Map() },
  },
});

const linksOf = (graph: ProcedureGraph, kind: LinkKind): Link<TriggerPort>[] =>
  kind === "trigger" ? triggerLinks(graph) : dataLinks(graph);

/** How many edges a link becomes once the groups at its ends are expanded. */
function copiesOf(
  link: Link<TriggerPort>,
  kind: LinkKind,
  groups: ReadonlyMap<string, GroupParts>,
): number {
  const from = groups.get(link.from.node)?.boundary[kind].leaving;
  const to = groups.get(link.to.node)?.boundary[kind].entering;
  return upTo(
    (from ? (from.get(link.from.port ?? MAIN_PORT) ?? 0) : 1) *
      (to ? (to.get(link.to.port ?? MAIN_PORT) ?? 0) : 1),
  );
}

/** One count. Each subgraph is read once, however often it is placed. */
interface Count {
  templates: TemplateCache;
  read: Map<ProcedureGraph, GroupParts>;
}

/** The groups of one level of a graph, each with its id. */
function groupsOf(
  graph: ProcedureGraph,
  count: Count,
  depth: number,
): [id: string, placed: GroupParts][] {
  const groups: [string, GroupParts][] = [];
  for (const node of graph.nodes) {
    if (!isGroupNode(node)) continue;
    let placed = emptyGroup(false);
    if (depth + 1 < MAX_PLACED_DEPTH) {
      try {
        const subgraph = resolveSubgraph(node, count.templates);
        placed = groupParts(subgraph, count, depth + 1);
      } catch {}
    }
    groups.push([node.id, placed]);
  }
  return groups;
}

const isComplete = (groups: readonly [string, GroupParts][]) =>
  groups.every(([, placed]) => placed.complete);

/** What each group, then each edge to or from one, adds, in a run's order. */
function* additionsOf(
  graph: ProcedureGraph,
  groups: readonly [string, GroupParts][],
): Iterable<{ group: string; parts: number }> {
  for (const [group, { parts }] of groups) yield { group, parts };
  const byId = new Map(groups);
  for (const kind of LINK_KINDS) {
    for (const link of linksOf(graph, kind)) {
      const parts = copiesOf(link, kind, byId) - 1;
      const group = byId.has(link.from.node) ? link.from.node : link.to.node;
      if (parts > 0) yield { group, parts };
    }
  }
}

function groupParts(
  subgraph: ProcedureGraph,
  count: Count,
  depth: number,
): GroupParts {
  const known = count.read.get(subgraph);
  if (known) return known;
  const { nodes, triggerEdges, dataEdges } = subgraph;
  const groups = groupsOf(subgraph, count, depth);
  const byId = new Map(groups);
  const placed = emptyGroup(isComplete(groups));
  placed.parts = nodes.length + triggerEdges.length + dataEdges.length;
  for (const { parts } of additionsOf(subgraph, groups)) {
    placed.parts = upTo(placed.parts + parts);
  }
  const input = nodes.find((n) => n.kind === "groupInput")?.id;
  const output = nodes.find((n) => n.kind === "groupOutput")?.id;
  for (const kind of LINK_KINDS) {
    const { entering, leaving } = placed.boundary[kind];
    for (const link of linksOf(subgraph, kind)) {
      const copies = copiesOf(link, kind, byId);
      if (link.from.node === input)
        add(entering, link.from.port ?? MAIN_PORT, copies);
      if (link.to.node === output)
        add(leaving, link.to.port ?? MAIN_PORT, copies);
    }
  }
  count.read.set(subgraph, placed);
  return placed;
}

function add(ports: Map<string, number>, port: string, copies: number): void {
  ports.set(port, upTo((ports.get(port) ?? 0) + copies));
}

/** A graph whose groups place more than `MAX_PLACED_PARTS`. */
export interface PlacedTooMany {
  /** The top-level group that takes the graph past the limit. */
  group: string;
  /** How many nodes and edges the groups place, when it could be counted. */
  count?: number;
}

/**
 * Whether the groups and templates of a graph place more nodes and edges in it
 * than a run allows. Counted without expanding them, in the time it takes to
 * read each template once.
 */
export function placedTooMany(
  graph: ProcedureGraph,
  templates: TemplateCache = { get: () => undefined },
): PlacedTooMany | undefined {
  const groups = groupsOf(graph, { templates, read: new Map() }, 0);
  let count = 0;
  let past: string | undefined;
  for (const { group, parts } of additionsOf(graph, groups)) {
    count = upTo(count + parts);
    if (count > MAX_PLACED_PARTS) past ??= group;
  }
  if (past === undefined) return undefined;
  const isCounted = count < UNCOUNTED && isComplete(groups);
  return isCounted ? { group: past, count } : { group: past };
}
