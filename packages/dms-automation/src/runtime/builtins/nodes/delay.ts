import { setTimeout as sleep } from "node:timers/promises";
import { type NodeExecute, nodeKinds } from "../../nodeKinds";

/** The longest wait one timer holds, about 24.8 days: a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const execute: NodeExecute = async (node, inputs, ctx) => {
  const ms = Number(node.config.ms ?? 0);
  for (let left = ms; left > 0; left -= MAX_TIMER_MS) {
    await sleep(Math.min(left, MAX_TIMER_MS), undefined, {
      signal: ctx.signal,
    });
  }
  ctx.setOutputs(inputs);
};

nodeKinds.register("delay", execute, {
  continuationPorts: ["main"],
  sidePorts: [],
  ui: {
    label: "$dms_automation.nodes.kinds.delay",
    icon: "i-ph-clock",
    category: "helper",
    hasTriggerIn: true,
    hasMainTriggerOut: true,
    staticTriggerOuts: [],
    staticDataIns: [],
    staticDataOuts: [],
    defaultConfig: { ms: 1000 },
    configSchema: {
      type: "object",
      properties: { ms: { type: "number", title: "Delay (ms)", minimum: 0 } },
    },
  },
});
