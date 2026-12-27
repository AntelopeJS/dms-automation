import { parsedProcedures } from "../db/models/parsed_procedures.model";
import type { GraphNode, ProcedureGraph } from "../types/graph";
import { webhookRouteOf, webhookTrigger } from "./builtins/triggers/webhook";
import type { GraphIssue } from "./graphIssues";

function webhookNodesOf(graph: ProcedureGraph | undefined): GraphNode[] {
  return (graph?.nodes ?? []).filter(
    (n) => n.kind === "trigger" && n.typeId === webhookTrigger.id,
  );
}

const routeKey = ({ method, path }: { method: string; path: string }) =>
  `${method} ${path}`;

/**
 * The webhooks of `graph` another enabled procedure already answers on, as
 * issues naming that procedure: blocking when `graph` is about to be
 * enabled, a warning on a draft.
 */
export async function webhookConflicts(
  graph: ProcedureGraph,
  procedureId: string | undefined,
  severity: GraphIssue["severity"],
): Promise<GraphIssue[]> {
  const webhooks = webhookNodesOf(graph);
  if (webhooks.length === 0) return [];
  const owners = new Map<string, string>();
  const all = await parsedProcedures(["created_at", "asc"]);
  for (const { procedure: other, graph: otherGraph } of all) {
    if (!other.enabled || other._id === procedureId) continue;
    for (const node of webhookNodesOf(otherGraph)) {
      const route = routeKey(webhookRouteOf(node.config));
      if (!owners.has(route)) owners.set(route, other.name);
    }
  }
  return webhooks.flatMap((node): GraphIssue[] => {
    const { method, path } = webhookRouteOf(node.config);
    const owner = owners.get(routeKey({ method, path }));
    if (!owner) return [];
    return [
      {
        severity,
        code: "webhookPathTaken",
        params: { method, path, procedure: owner },
        message: `${method} ${path} already answers for the procedure "${owner}"`,
        nodeId: node.id,
      },
    ];
  });
}

/** `path` as the router tells it from another: a parameter by its place, not its name. */
const withoutNames = (path: string) => path.replace(/\/:[^/]*/g, "/:");

/**
 * `path` numbered on its last segment without a parameter, since a numbered
 * parameter still answers the calls of the original.
 */
function numbered(path: string, n: number): string {
  const segments = path.split("/");
  const at = segments.findLastIndex((s) => s !== "" && !s.includes(":"));
  return at === -1
    ? `/webhook-${n}${path}`
    : segments.with(at, `${segments[at]}-${n}`).join("/");
}

/**
 * `graph` with its webhooks moved to paths no procedure uses yet (`-2`,
 * `-3`… appended): a new procedure never shares the route of another. The
 * webhooks of `graph` that share a path, each for a method, still share it.
 */
export async function withFreeWebhookPaths(
  graph: ProcedureGraph,
): Promise<ProcedureGraph> {
  if (webhookNodesOf(graph).length === 0) return graph;
  const taken = new Set<string>();
  for (const other of await parsedProcedures()) {
    for (const node of webhookNodesOf(other.graph)) {
      taken.add(withoutNames(webhookRouteOf(node.config).path));
    }
  }
  const copy = structuredClone(graph);
  const moved = new Map<string, string>();
  for (const node of webhookNodesOf(copy)) {
    const { path } = webhookRouteOf(node.config);
    if (!path) continue;
    let free = moved.get(path) ?? path;
    if (!moved.has(path)) {
      for (let n = 2; taken.has(withoutNames(free)); n++)
        free = numbered(path, n);
    }
    moved.set(path, free);
    taken.add(withoutNames(free));
    if (free !== path) node.config = { ...node.config, path: free };
  }
  return copy;
}
