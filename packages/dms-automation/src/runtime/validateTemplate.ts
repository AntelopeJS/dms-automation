import { isGroupNode, type ProcedureGraph } from "../types/graph";
import type { TemplateCache } from "./resolveSubgraph";

/**
 * Returns the cycle path of template ids if saving `candidateId` with
 * `candidateSubgraph` creates a reference cycle, or null otherwise.
 */
export function findTemplateRefCycle(
  candidateId: string,
  candidateSubgraph: ProcedureGraph,
  lookup: TemplateCache,
): string[] | null {
  return dfs(candidateSubgraph, {
    path: [candidateId],
    visitedClean: new Set<string>(),
    lookup,
  });
}

interface RefWalk {
  path: string[];
  visitedClean: Set<string>;
  lookup: TemplateCache;
}

/**
 * Missing templates are not cycles (reported by the route layer). Local
 * groups open no template frame, so their inline subgraph is searched without
 * pushing onto `path`.
 */
function dfs(subgraph: ProcedureGraph, walk: RefWalk): string[] | null {
  const { path, visitedClean, lookup } = walk;
  for (const n of subgraph.nodes) {
    if (!isGroupNode(n)) continue;
    const g = n;

    if (g.templateId !== undefined) {
      const refId = g.templateId;

      const startIdx = path.indexOf(refId);
      if (startIdx !== -1) {
        return [...path.slice(startIdx), refId];
      }

      if (visitedClean.has(refId)) continue;

      const ref = lookup.get(refId);
      if (!ref) continue;

      path.push(refId);
      const found = dfs(ref.subgraph, walk);
      if (found) return found;
      path.pop();
      visitedClean.add(refId);
    } else if (g.subgraph) {
      const found = dfs(g.subgraph, walk);
      if (found) return found;
    }
  }
  return null;
}
