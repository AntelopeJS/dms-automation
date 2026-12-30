import { auto, list } from "../../auto.mjs";
import { logsOf } from "../../procs.mjs";
import { instance, port } from "./templates-kit.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */
/** @typedef {import("../../auto.mjs").Row} Row */

export const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {Ctx} ctx The journey
 * @param {string} id A template
 * @returns {Promise<import("../../auto.mjs").Answer>} The template
 */
export const readTemplate = (ctx, id) => auto(ctx, `read template ${id.slice(0, 8)}`, "GET", `/templates/${id}`);

/**
 * The `[level, message]` pairs logged by one step of a run.
 *
 * @param {Ctx} ctx The journey
 * @param {string} runId The run
 * @param {string} [node] The step id
 * @returns {Promise<[unknown, unknown][]>} One `[level, message]` per entry of the step
 */
export async function stepLog(ctx, runId, node = "g1__log") {
  return (await logsOf(ctx, runId)).filter((entry) => entry.nodeId === node && entry.source !== "exec").map((entry) => [entry.level, entry.message]);
}

/**
 * The node of a stored procedure graph.
 *
 * @param {Row} procedure The procedure
 * @param {string} nodeId The node
 * @returns {Row} The node, empty when missing
 */
export function nodeOf(procedure, nodeId) {
  return list(procedure, "graph", "nodes").find((node) => node.id === nodeId) ?? {};
}

/**
 * A template whose subgraph places another template once.
 *
 * @param {string} innerId The placed template
 * @returns {Row} The subgraph
 */
export function nestingSubgraph(innerId) {
  return {
    nodes: [
      { id: "gi", kind: "groupInput", config: {}, position: { x: 0, y: 0 } },
      instance("inner", innerId),
      { id: "go", kind: "groupOutput", config: {}, position: { x: 400, y: 0 } },
    ],
    triggerEdges: [
      { id: "n1", from: { node: "gi", branch: "main" }, to: { node: "inner", branch: "main" } },
      { id: "n2", from: { node: "inner", branch: "main" }, to: { node: "go", branch: "main" } },
    ],
    dataEdges: [
      { id: "n3", from: { node: "gi", port: "text" }, to: { node: "inner", field: "text" } },
      { id: "n4", from: { node: "inner", port: "echo" }, to: { node: "go", field: "echo" } },
    ],
  };
}

/**
 * Local groups nested `depth` levels deep, each holding the next.
 *
 * @param {number} depth How many groups are nested
 * @returns {Row} A template subgraph
 */
export function nestedGroups(depth) {
  /** @type {Row} */
  let inner = { nodes: [{ id: "gi", kind: "groupInput", config: {}, position: { x: 0, y: 0 } }, { id: "go", kind: "groupOutput", config: {}, position: { x: 400, y: 0 } }], triggerEdges: [], dataEdges: [] };
  for (let level = depth; level >= 1; level -= 1) {
    inner = {
      nodes: [
        { id: "gi", kind: "groupInput", config: {}, position: { x: 0, y: 0 } },
        { id: `g${level}`, kind: "group", config: {}, ports: [port("main", "trigger", "in")], subgraph: inner, position: { x: 200, y: 0 } },
        { id: "go", kind: "groupOutput", config: {}, position: { x: 400, y: 0 } },
      ],
      triggerEdges: [],
      dataEdges: [],
    };
  }
  return inner;
}
