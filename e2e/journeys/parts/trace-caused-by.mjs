import { auto, check, pick, same, text } from "../../auto.mjs";
import { action, chain, createProcedure, runNow, trigger } from "../../procs.mjs";
import { openPage, textWhen } from "./runs-common.mjs";
import { flat } from "./trace-rerun.mjs";
import { enabledProcedure, eventGraph, runsUntil } from "./triggers-common.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */

export const causedByJourneys = [
  {
    id: "a-run-a-step-of-another-procedure-started-names-it-and-opens-its-run",
    title: "a run that a step of another procedure started says Started by a run of that procedure on its trace, with Open that run, which opens the run that started it; that run has no such banner",
    entryPoint: "GET /runs/:id, /modules/automation/trace?run=",
    async run(/** @type {Ctx} */ ctx) {
      const topic = ctx.unique("caused");
      const causeName = ctx.unique("Cause ☕");
      const effect = await enabledProcedure(ctx, { name: ctx.unique("Effect"), graph: eventGraph(topic, "caused") });
      const cause = await createProcedure(ctx, { name: causeName, graph: chain([trigger("t"), action("fire", "verify.fire", { topic })]) });
      const causeRun = (await runNow(ctx, cause, {})).runId;
      const [effectRun] = await runsUntil(ctx, effect.id, 1);
      const effectRunId = text(effectRun, "_id");
      const detail = (await auto(ctx, "the run the step started", "GET", `/runs/${effectRunId}`)).body;
      await ctx.verify("the API names the run that started it", [same("causedBy", pick(detail, "causedBy"), { procedureId: cause, procedureName: causeName, runId: causeRun })]);
      const { tab } = await openPage(ctx, `/modules/automation/trace?run=${effectRunId}`, /Run history/);
      const shown = flat(await textWhen(tab, /Started by a run of/, 40_000));
      await ctx.verify("the trace", [check("the banner names the procedure and offers its run", shown.includes(`Started by a run of ${causeName} Open that run`), shown.slice(0, 700))]);
      await tab.page.getByRole("button", { name: "Open that run" }).click({ timeout: 10_000 });
      await tab.page.waitForTimeout(1500);
      await ctx.verify("Open that run", [same("goes to the run that started it", new URL(tab.page.url()).searchParams.get("run"), causeRun)]);
      const causePage = flat(await textWhen(tab, /PROCEDURE VERSION/i, 40_000));
      await ctx.verify("the run that started it", [check("has no Started by banner", !causePage.includes("Started by a run of"), causePage.slice(0, 700))]);
    },
  },
];
