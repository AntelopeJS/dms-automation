import type {
  GraphNode as AppGraphNode,
  GroupPort,
  JsonSchema,
  NodeKind,
  DataEdge,
  TriggerEdge,
} from "../../../composables/useGraphConnect";
import type { CanvasProps, NodeHandles } from "./types";
import { SENTINEL_KINDS } from "./types";

/** The port lists a node's `data` payload hands its renderer. */
export interface NodePorts {
  hasTriggerIn?: boolean;
  hasMainTriggerOut?: boolean;
  triggerOuts?: string[];
  dataIns?: Array<{ name: string }>;
  dataOuts?: Array<{ name: string }>;
}

export function vfTypeFor(kind: NodeKind): string {
  if (kind === "group") return "group";
  if (kind === "groupInput") return "groupInput";
  if (kind === "groupOutput") return "groupOutput";
  return "genericNode";
}

export function propsOf(schema: JsonSchema | undefined) {
  if (!schema?.properties) return [];
  return Object.entries(schema.properties).map(([name, p]) => ({
    name,
    type: Array.isArray(p?.type) ? p?.type[0] : p?.type,
    title: p?.title,
  }));
}

/**
 * What a screen reader announces for a node: its type when the node has a
 * name of its own, its name, and what it does.
 */
export function ariaLabelOf(data: {
  label?: string;
  typeName?: string;
  summary?: string;
}) {
  if (!data.label) return undefined;
  const type =
    data.typeName && data.typeName !== data.label ? `${data.typeName}: ` : "";
  return `${type}${data.label}${data.summary ? `, ${data.summary}` : ""}`;
}

function handlePrefix(
  kind: NodeKind | undefined,
  sentinel: "groupInput" | "groupOutput",
): string {
  return kind === "group" || kind === sentinel ? `${kind}-` : "";
}

/**
 * The trigger-in handle of an edge's target. A group node and a groupOutput
 * sentinel have one per port, named by `e.to.branch` (the sentinel's per
 * declared trigger-out port of the outer group); any other node has the single
 * `trigger-in`.
 */
export function triggerTargetHandle(
  e: TriggerEdge,
  targetKind: NodeKind | undefined,
): string {
  const prefix = handlePrefix(targetKind, "groupOutput");
  return prefix ? `${prefix}trigger-in-${e.to.branch}` : "trigger-in";
}

/**
 * The trigger-out handle of an edge's source. On a group node and a groupInput
 * sentinel the branch name is the port name.
 */
export function triggerSourceHandle(
  e: TriggerEdge,
  sourceKind: NodeKind | undefined,
): string {
  return `${handlePrefix(sourceKind, "groupInput")}trigger-out-${e.from.branch ?? "main"}`;
}

export function dataSourceHandle(
  e: DataEdge,
  sourceKind: NodeKind | undefined,
): string {
  return `${handlePrefix(sourceKind, "groupInput")}data-out-${e.from.port}`;
}

export function dataTargetHandle(
  e: DataEdge,
  targetKind: NodeKind | undefined,
): string {
  return `${handlePrefix(targetKind, "groupOutput")}data-in-${e.to.field}`;
}

/**
 * After a run, the edges it took are drawn solid and the one into the failing
 * step red; the others fade.
 */
export function edgeClass(
  runs: CanvasProps["runStates"],
  from: string,
  to: string,
): string {
  if (!runs) return "edge-trigger";
  const target = runs.get(to)?.status;
  const taken = runs.has(from) && target && target !== "skipped";
  if (taken && target === "failed") return "edge-trigger edge-failed";
  return taken ? "edge-trigger edge-taken" : "edge-trigger edge-idle";
}

/**
 * The handles a node draws, named as its renderer names them (see the handle
 * prefix table in useGraphConnect).
 */
export function handlesOf(
  node: AppGraphNode,
  parentGroupPorts: GroupPort[] | undefined,
  dataFor: (node: AppGraphNode) => NodePorts,
): NodeHandles {
  if (node.kind === "group" || SENTINEL_KINDS.has(node.kind)) {
    const isGroup = node.kind === "group";
    const ports = isGroup ? (node.ports ?? []) : (parentGroupPorts ?? []);
    const pick = (
      kind: GroupPort["kind"],
      direction: GroupPort["direction"],
      side: "in" | "out",
    ) =>
      ports
        .filter((p) => p.kind === kind && p.direction === direction)
        .map((p) => ({
          id: `${node.kind}-${kind}-${side}-${p.name}`,
          name: p.name,
        }));
    return {
      triggerIns:
        node.kind === "groupInput"
          ? []
          : pick("trigger", isGroup ? "in" : "out", "in"),
      triggerOuts:
        node.kind === "groupOutput"
          ? []
          : pick("trigger", isGroup ? "out" : "in", "out"),
      dataIns:
        node.kind === "groupInput"
          ? []
          : pick("data", isGroup ? "in" : "out", "in"),
      dataOuts:
        node.kind === "groupOutput"
          ? []
          : pick("data", isGroup ? "out" : "in", "out"),
    };
  }
  const data = dataFor(node);
  const branches = [
    ...(data.hasMainTriggerOut === false ? [] : ["main"]),
    ...(data.triggerOuts ?? []),
  ];
  return {
    triggerIns:
      data.hasTriggerIn === false ? [] : [{ id: "trigger-in", name: "" }],
    triggerOuts: branches.map((name) => ({ id: `trigger-out-${name}`, name })),
    dataIns: (data.dataIns ?? []).map((p) => ({
      id: `data-in-${p.name}`,
      name: p.name,
    })),
    dataOuts: (data.dataOuts ?? []).map((p) => ({
      id: `data-out-${p.name}`,
      name: p.name,
    })),
  };
}
