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

/** How far decimal steps round from a whole count: 0.9 / 0.3 is just over 3. */
const ROUNDING = 1e-9;

/** How many values a range from `start` up to `end`, left out, holds. */
export function rangeLength(start: number, end: number, step: number): number {
  const exact = (end - start) / step;
  const whole = Math.round(exact);
  const isWhole = Math.abs(exact - whole) < ROUNDING;
  return Math.max(0, isWhole ? whole : Math.ceil(exact));
}

/**
 * Runs the loop body once per value. A range over the iteration limit is
 * refused before the first iteration, rather than after the limit's worth of
 * them. `main` auto-propagates after execute returns. `start`, `end` and
 * `step` are data-ins that execute defaults to 0, 0 and 1 itself, so the kind
 * needs no configSchema and no defaultConfig.
 *
 * The outputs start empty: in an outer loop, a range without a value must not
 * show the last one of the previous item.
 */
const execute: NodeExecute = async (_node, inputs, ctx) => {
  const start = Number(inputs.start ?? 0);
  const end = Number(inputs.end ?? 0);
  const step = Number(inputs.step ?? 1);

  ctx.setOutputs({});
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

  const iterations = rangeLength(start, end, step);
  assertLoopLength("forRange", iterations);

  for (let i = 0; i < iterations; i++) {
    ctx.setOutputs({ value: start + i * step, index: i });
    await ctx.fireTrigger("body", { iteration: i });
    await yieldBetweenIterations(i + 1);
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
