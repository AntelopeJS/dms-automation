import { check, pick, same, text } from "../../auto.mjs";
import { createProcedure, runOf } from "../../procs.mjs";
import { actionNode, chainGraph, runProcedure, stepOf, triggerNode } from "./interface-calls.mjs";
import { strings } from "./package-shared.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */
/** @typedef {import("../../auto.mjs").Row} Row */

export const moreContractJourneys = [
  {
    id: "the-execution-context-carries-the-ids-of-the-run-and-the-node",
    integration: true,
    title: "ExecutionCtx holds procedureId, runId and nodeId, and dryRun reads false in a real run",
    entryPoint: "ExecutionCtx in execute, GET /runs/:id",
    async run(/** @type {Ctx} */ ctx) {
      const id = await createProcedure(ctx, {
        graph: chainGraph([triggerNode("t"), actionNode("who-am-i é", "verify.context"), actionNode("again", "verify.context"), actionNode("shape", "verify.context-shape")]),
      });
      const outcome = await runProcedure(ctx, id);
      const run = await runOf(ctx, text(outcome.result, "runId"));
      const other = await runOf(ctx, text((await runProcedure(ctx, id)).result, "runId"));
      /** @param {Row} from @param {string} node */
      const output = (from, node) => pick(stepOf(from, node).output, "value");
      const runId = text(output(run, "who-am-i é"), "runId");
      await ctx.verify("the context", [
        same("first node: procedureId, nodeId and dryRun", [pick(output(run, "who-am-i é"), "procedureId"), pick(output(run, "who-am-i é"), "nodeId"), pick(output(run, "who-am-i é"), "dryRun")], [id, "who-am-i é", false]),
        same("second node: procedureId, nodeId and dryRun", [pick(output(run, "again"), "procedureId"), pick(output(run, "again"), "nodeId"), pick(output(run, "again"), "dryRun")], [id, "again", false]),
        check("runId is a non-empty string", runId.length > 0, runId),
        same("the context has no tenant and no user", [pick(output(run, "shape"), "hasTenant"), pick(output(run, "shape"), "hasUser")], [false, false]),
        same(
          "it holds the identifiers and the log function",
          ["log", "nodeId", "procedureId", "runId"].filter((key) => !strings(pick(output(run, "shape"), "keys")).includes(key)),
          [],
        ),
        same("both nodes of a run see one runId", text(output(run, "again"), "runId"), runId),
        check("another run has another runId", text(output(other, "again"), "runId") !== runId, [runId, text(output(other, "again"), "runId")]),
      ]);
    },
  },
];
