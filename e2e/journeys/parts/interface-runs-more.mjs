import { auto, check, list, pick, same, text } from "../../auto.mjs";
import { createProcedure, runOf, runsOfProcedure, until } from "../../procs.mjs";
import { actionNode, chainGraph, logGraph, runProcedure, triggerNode } from "./interface-calls.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */
/** @typedef {import("../../auto.mjs").Row} Row */

export const moreRunJourneys = [
  {
    id: "run-procedure-answers-the-outcome-runs-a-paused-procedure-and-counts-in-health",
    integration: true,
    title: "RunProcedure resolves to { runId, status, errorMessage? }, runs a paused procedure too, and stores an ordinary run that counts in the health figures",
    entryPoint: "RunProcedure(id), PUT /procedures/:id/enabled, GET /stats/health, GET /procedures/:id/runs",
    async run(/** @type {Ctx} */ ctx) {
      const ok = await createProcedure(ctx, {
        name: ctx.unique("Okay"),
        graph: logGraph("fine é"),
      });
      await auto(ctx, "enable", "PUT", `/procedures/${ok}/enabled`, {
        body: { enabled: true },
      });
      await auto(ctx, "pause", "PUT", `/procedures/${ok}/enabled`, {
        body: { enabled: false },
      });
      const paused = await runProcedure(ctx, ok, { payload: { p: 1 } });
      const pausedRun = await runOf(ctx, text(paused.result, "runId"));
      await ctx.verify("a paused procedure runs", [
        same("the outcome has exactly runId and status", Object.keys(paused.result).sort(), ["runId", "status"]),
        same("status", paused.result.status, "ok"),
        same("the stored run is an ordinary run", [pausedRun.kind, pausedRun.status, pausedRun.procedureId], ["run", "ok", ok]),
        same(
          "it appears in the procedure's runs",
          (await until(() => runsOfProcedure(ctx, ok), (rows) => rows.length > 0)).map((row) => [row._id, row.kind]),
          [[text(paused.result, "runId"), "run"]],
        ),
        same("the procedure is still paused", pick((await auto(ctx, "read", "GET", `/procedures/${ok}`)).body, "enabled"), false),
      ]);
      const bad = await createProcedure(ctx, {
        name: ctx.unique("Broken"),
        graph: chainGraph([triggerNode("t"), actionNode("boom", "verify.fail", { message: "kaputt ß" })]),
      });
      await auto(ctx, "enable", "PUT", `/procedures/${bad}/enabled`, {
        body: { enabled: true },
      });
      const before = await auto(ctx, "health before", "GET", "/stats/health");
      const failed = await runProcedure(ctx, bad);
      const after = await auto(ctx, "health after", "GET", "/stats/health");
      await ctx.verify("a failed run", [
        same("the outcome", [failed.result.status, failed.result.errorMessage, Object.keys(failed.result).sort()], ["failed", "kaputt ß", ["errorMessage", "runId", "status"]]),
        same("health before", pick(before.body, "title", "key"), "dms_automation.health.healthy"),
        same("health after names the procedure as failing", [pick(after.body, "title", "key"), pick(after.body, "title", "params", "count", "value")], ["dms_automation.health.failing", 1]),
      ]);
      const procedures = await auto(ctx, "the procedure list", "GET", "/procedures");
      const row = list(procedures.body, "results").find((candidate) => candidate._id === bad) ?? {};
      await ctx.verify("the list", [check("the broken procedure is listed", row._id === bad, row)]);
    },
  },
];
