import { kindOf } from "../../../types/dataValue";
import { type NodeExecute, nodeKinds } from "../../nodeKinds";
import { assertLoopLength, yieldBetweenIterations } from "./forRange";

/**
 * Runs the loop body once per item. A list over the iteration limit is refused
 * before the first iteration. The outputs start empty: in an outer loop, an
 * empty list must not show the last value of the previous one.
 *
 * `main` auto-propagates after execute returns (implicit continuation):
 * unclaimed ports stay live in the outer walk, so the downstream of
 * foreach.main folds back into the parent flow rather than nesting
 * under a `main` child fire.
 */
const execute: NodeExecute = async (_node, inputs, ctx) => {
  const raw = inputs.items;
  const items = Array.isArray(raw) ? raw : [];
  ctx.setOutputs({});
  if (!Array.isArray(raw)) {
    ctx.log(
      "warn",
      `foreach "items" input is not an array (got ${kindOf(raw)}); iterating zero times`,
    );
  }
  assertLoopLength("foreach", items.length);
  for (let i = 0; i < items.length; i++) {
    ctx.setOutputs({ value: items[i], index: i });
    await ctx.fireTrigger("body", { iteration: i });
    await yieldBetweenIterations(i + 1);
  }
};

nodeKinds.register("foreach", execute, {
  continuationPorts: ["main"],
  sidePorts: ["body"],
  ui: {
    label: "$dms_automation.nodes.kinds.foreach",
    icon: "i-ph-arrows-clockwise",
    category: "flow",
    hasTriggerIn: true,
    hasMainTriggerOut: true,
    staticTriggerOuts: ["body"],
    staticDataIns: [{ name: "items", type: "array" }],
    staticDataOuts: [{ name: "value" }, { name: "index", type: "number" }],
    defaultConfig: {},
    configSchema: { type: "object", properties: {} },
  },
});
