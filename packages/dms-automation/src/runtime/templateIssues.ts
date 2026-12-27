import {
  isGroupNode,
  type GroupPort,
  type ProcedureGraph,
} from "../types/graph";
import type { TemplateCache } from "./resolveSubgraph";
import { MAIN_PORT } from "./subwalk";
import type { GraphProblem } from "./validate";

type Template = NonNullable<ReturnType<TemplateCache["get"]>>;

/** A port of a group, as a wire outside of it names it. */
type PortEnd = Pick<GroupPort, "kind" | "direction" | "name">;

/** The ports the wires inside a template use, whether it lists them or not. */
function portsWiredInside({ subgraph }: Template): PortEnd[] {
  const kindOf = new Map(subgraph.nodes.map((n) => [n.id, n.kind]));
  const isInput = (id: string) => kindOf.get(id) === "groupInput";
  const isOutput = (id: string) => kindOf.get(id) === "groupOutput";
  return [
    ...subgraph.triggerEdges.flatMap(({ from, to }) => [
      ...(isInput(from.node) ? [triggerEnd("in", from.branch)] : []),
      ...(isOutput(to.node) ? [triggerEnd("out", to.branch)] : []),
    ]),
    ...subgraph.dataEdges.flatMap(({ from, to }) => [
      ...(isInput(from.node) ? [dataEnd("in", from.port)] : []),
      ...(isOutput(to.node) ? [dataEnd("out", to.field)] : []),
    ]),
  ];
}

const triggerEnd = (
  direction: PortEnd["direction"],
  name: string = MAIN_PORT,
): PortEnd => ({ kind: "trigger", direction, name });

const dataEnd = (direction: PortEnd["direction"], name: string): PortEnd => ({
  kind: "data",
  direction,
  name,
});

/** The ports the wires of `level` use on the group `nodeId` and its template no longer has. */
function missingPorts(
  level: ProcedureGraph,
  nodeId: string,
  template: Template,
): PortEnd[] {
  const used = [
    ...level.triggerEdges.flatMap(({ from, to }) => [
      ...(from.node === nodeId ? [triggerEnd("out", from.branch)] : []),
      ...(to.node === nodeId ? [triggerEnd("in", to.branch)] : []),
    ]),
    ...level.dataEdges.flatMap(({ from, to }) => [
      ...(from.node === nodeId ? [dataEnd("out", from.port)] : []),
      ...(to.node === nodeId ? [dataEnd("in", to.field)] : []),
    ]),
  ];
  const known = [...(template.ports ?? []), ...portsWiredInside(template)];
  return used.filter(
    (end) =>
      !known.some(
        (port) =>
          port.kind === end.kind &&
          port.direction === end.direction &&
          port.name === end.name,
      ),
  );
}

/**
 * What the template instances of a graph miss: a template deleted since, or a
 * port it no longer has while a wire still uses it. Such a wire leads nowhere
 * once the template is expanded: the run ends without the steps behind it, or
 * a step reads no value. A value sent to an input that is gone is only unread,
 * which is a warning.
 *
 * Local groups and the templates themselves are entered, each template once,
 * and a problem inside is reported on the node of `graph` that leads to it.
 */
export function templateIssues(
  graph: ProcedureGraph,
  templates: TemplateCache,
  entered = new Set<string>(),
  reportOn?: string,
): GraphProblem[] {
  const problems: GraphProblem[] = [];
  for (const node of graph.nodes) {
    if (!isGroupNode(node)) continue;
    const nodeId = reportOn ?? node.id;
    const { templateId } = node;
    const template =
      templateId === undefined ? undefined : templates.get(templateId);
    if (templateId !== undefined && !template) {
      problems.push({
        severity: "error",
        code: "unknownTemplate",
        params: { template: templateId },
        message: `template "${templateId}" not found`,
        nodeId,
      });
      continue;
    }
    const missing = template ? missingPorts(graph, node.id, template) : [];
    for (const { kind, direction, name: port } of missing) {
      const isUnread = kind === "data" && direction === "in";
      problems.push({
        severity: isUnread ? "warning" : "error",
        code: "templatePortGone",
        params: { port },
        message: `a wire uses port "${port}", which the template of group "${node.id}" no longer has`,
        nodeId,
      });
    }
    if (templateId !== undefined) {
      if (entered.has(templateId)) continue;
      entered.add(templateId);
    }
    const inner = template?.subgraph ?? node.subgraph;
    if (inner)
      problems.push(...templateIssues(inner, templates, entered, nodeId));
  }
  return problems;
}
