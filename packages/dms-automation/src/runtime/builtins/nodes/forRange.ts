import { setImmediate as nextTick } from "node:timers/promises";
import { type NodeExecute, nodeKinds } from "../../nodeKinds";

/**
 * The most iterations a loop runs. Every iteration is logged and the run is
 * kept as one document, so a longer loop loses most of its log anyway; a job
 * that needs more belongs in batches.
 */
export const MAX_LOOP_ITERATIONS = 10_000;

/** Iterations run between two yields to the event loop. */
const ITERATIONS_PER_YIELD = 50;

/** Refuses a loop over the limit, before its first iteration. */
export function assertLoopLength(kind: string, iterations: number): void {
  if (iterations <= MAX_LOOP_ITERATIONS) return;
  throw new Error(
    `${kind} would run ${iterations} iterations, more than the ${MAX_LOOP_ITERATIONS} allowed`,
  );
}

/**
 * Lets the other requests through now and then: a long loop of fast steps
 * would otherwise hold the server.
 */
export async function yieldBetweenIterations(done: number): Promise<void> {
  if (done % ITERATIONS_PER_YIELD === 0) await nextTick();
}

/**
 * Runs the loop body once per value. A range over the iteration limit is
 * refused before the first iteration, rather than after the limit's worth of
 * them. `main` auto-propagates after execute returns. `start`, `end` and
 * `step` are data-ins that execute defaults to 0, 0 and 1 itself, so the kind
 * needs no configSchema and no defaultConfig.
 */
const execute: NodeExecute = async (_node, inputs, ctx) => {
  const start = Number(inputs.start ?? 0);
  const end = Number(inputs.end ?? 0);
  const step = Number(inputs.step ?? 1);

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    !Number.isFinite(step)
  ) {
    ctx.log(
      "warn",
      `forRange has non-finite input(s) (start=${start}, end=${end}, step=${step}); iterating zero times`,
    );
    return;
  }
  if (step === 0) {
    throw new Error("forRange: step must be non-zero");
  }

  const iterations = Math.max(0, Math.ceil((end - start) / step));
  assertLoopLength("forRange", iterations);

  let value = start;
  let i = 0;
  const goingUp = step > 0;
  while (goingUp ? value < end : value > end) {
    ctx.setOutputs({ value, index: i });
    await ctx.fireTrigger("body", { iteration: i });
    value += step;
    i += 1;
    await yieldBetweenIterations(i);
  }
};

nodeKinds.register("forRange", execute, {
  continuationPorts: ["main"],
  sidePorts: ["body"],
  ui: {
    label: "$dms_automation.nodes.kinds.forRange",
    icon: "i-ph-arrow-clockwise",
    category: "flow",
    hasTriggerIn: true,
    hasMainTriggerOut: true,
    staticTriggerOuts: ["body"],
    staticDataIns: [
      { name: "start", type: "number" },
      { name: "end", type: "number" },
      { name: "step", type: "number" },
    ],
    staticDataOuts: [
      { name: "value", type: "number" },
      { name: "index", type: "number" },
    ],
  },
});
