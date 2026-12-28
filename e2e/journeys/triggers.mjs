import { byRunner, guarded } from "../guard.mjs";
import { auto, list, pick, same, text } from "../auto.mjs";
import { ledger, manualLog, runsOfProcedure, statusIs } from "../procs.mjs";
import { emit, enabledProcedure, ofKind, payloadOf, runDetail, runsUntil, saveGraph, summaryOf, summaryUntil, triggerGraph, eventGraph } from "./parts/triggers-common.mjs";
import { lifecycleJourneys } from "./parts/triggers-lifecycle.mjs";

/** @typedef {import("../auto.mjs").Ctx} Ctx */

const all = guarded([
  {
    id: "a-replicated-trigger-starts-a-run-with-the-payload-it-emits",
    integration: true,
    title: "a replicated trigger (the module's Webhook and Manual are replicated; a module's own type is declared so) is armed with its settings, and each emit starts one run per armed procedure with the emitted JSON as payload, the trigger's output and the run's stored payload",
    entryPoint: "RegisterTriggerType (verify.event), POST /verify-auto/emit, GET /runs/:id",
    async run(/** @type {Ctx} */ ctx) {
      const one = (await enabledProcedure(ctx, { name: ctx.unique("Alpha one"), graph: eventGraph("alpha", "alpha") })).id;
      const two = (await enabledProcedure(ctx, { name: ctx.unique("Alpha two"), graph: eventGraph("alpha", "alpha") })).id;
      const beta = (await enabledProcedure(ctx, { name: ctx.unique("Beta"), graph: eventGraph("beta", "beta") })).id;
      const armed = await ledger(ctx);
      await ctx.verify("enabling arms each trigger with its own settings", [same("activations", ofKind(armed.entries, "activate").map((entry) => [entry.type, entry.topic]).sort((x, y) => String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0), [["verify.event", "alpha"], ["verify.event", "alpha"], ["verify.event", "beta"]])]);
      const payload = { topic: "alpha", value: "héllo 日本 😀", extra: { n: [1, 2.5, { a: null }], t: true } };
      const emitted = await emit(ctx, "alpha", payload);
      const [first] = await runsUntil(ctx, one, 1);
      const [second] = await runsUntil(ctx, two, 1);
      const none = await runsOfProcedure(ctx, beta);
      const detail = await runDetail(ctx, text(first, "_id"));
      await ctx.verify("an emit reaches the armed procedures of its topic", [
        same("two handles were fired", emitted, 2),
        same("first procedure ran once", (await runsOfProcedure(ctx, one)).length, 1),
        same("second procedure ran once", (await runsOfProcedure(ctx, two)).length, 1),
        same("the other topic did not run", none.length, 0),
        same("the stored payload", payloadOf(detail), payload),
        same("the run's trigger", [text(detail, "trigger", "typeId"), detail.kind, detail.status], ["verify.event", "run", "ok"]),
        same("the trigger step's output is the payload", list(detail, "trace", "steps")[0]?.output, { type: "object", value: payload }),
        same("the second run has the same payload", payloadOf(await runDetail(ctx, text(second, "_id"))), payload),
        same("the step ran once per run", (await ledger(ctx)).counters["tick:alpha"], 2),
      ]);

      const values = [["a string", "plain text é"], ["a number", 42], ["zero", 0], ["null", null], ["an array", [1, "two", [3]]], ["false", false], ["an empty object", {}], ["a long text", "x".repeat(5000)]];
      const stored = [];
      let count = 1;
      for (const [label, value] of values) {
        await emit(ctx, "alpha", value);
        count += 1;
        const runs = await runsUntil(ctx, one, count);
        stored.push(same(label, payloadOf(await runDetail(ctx, text(runs[0], "_id"))), value));
      }
      await ctx.verify("every JSON value is the payload as emitted", stored);
      const history = await runsOfProcedure(ctx, one);
      await ctx.verify("the runs are newest first", [same("started order", history.map((run) => new Date(String(run.startedAt)).getTime()), history.map((run) => new Date(String(run.startedAt)).getTime()).sort((a, b) => b - a))]);
    },
  },
  {
    id: "a-trigger-that-cannot-arm-makes-its-procedure-failing-with-the-reason",
    integration: true,
    title: "an enabled procedure whose trigger's activate throws is Failing with the thrown message as its reason, never ran, and is back to normal once paused or fixed",
    entryPoint: "RegisterTriggerType (verify.bad-arm), GET /procedures/summary, GET /stats/attention",
    async run(/** @type {Ctx} */ ctx) {
      const name = ctx.unique("Cannot arm");
      const { id, enabled } = await enabledProcedure(ctx, { name, graph: triggerGraph("verify.bad-arm", {}) });
      const row = await summaryUntil(ctx, id, (candidate) => candidate.status === "failing");
      await ctx.verify("the procedure is failing with the thrown message", [
        statusIs(enabled, 200, "enabling is accepted"),
        same("the state", row.status, "failing"),
        same("the last error", row.lastError, "the fixture refuses to arm"),
        same("the reason as the pages word it", row.statusDetail, { key: "dms_automation.procedures.detail.triggerError", params: { error: { key: "dms_automation.editor.problems.codes.armFailed", params: { error: "the fixture refuses to arm" } } } }),
        same("it never ran", [row.runs, row.lastRunId], [0, null]),
        same("activate was attempted", ofKind((await ledger(ctx)).entries, "activate-refused").length >= 1, true),
      ]);
      const attention = list((await auto(ctx, "needs attention", "GET", "/stats/attention")).body, "items");
      await ctx.verify("Needs attention", [
        same("the procedure", attention.map((item) => text(item, "name")), [name]),
        same("its state", attention.map((item) => item.state), ["failing"]),
        same("its arm error", pick(attention[0], "armError"), { code: "armFailed", params: { error: "the fixture refuses to arm" }, message: "the fixture refuses to arm" }),
      ]);
      const pause = await auto(ctx, "pause", "PUT", `/procedures/${id}/enabled`, { body: { enabled: false } });
      const paused = await summaryOf(ctx, id);
      const resume = await auto(ctx, "resume", "PUT", `/procedures/${id}/enabled`, { body: { enabled: true } });
      const failing = await summaryUntil(ctx, id, (candidate) => candidate.status === "failing");
      const fixed = await saveGraph(ctx, id, manualLog("now fine"), { enabled: true, name });
      const healthy = await summaryUntil(ctx, id, (candidate) => candidate.status === "healthy");
      await ctx.verify("pausing hides the reason, resuming brings it back, replacing the trigger clears it", [
        statusIs(pause, 200, "pausing answers 200"),
        same("paused", [paused.status, paused.lastError], ["paused", null]),
        statusIs(resume, 200, "resuming answers 200"),
        same("failing again", failing.status, "failing"),
        statusIs(fixed, 200, "saving a graph with a Manual trigger answers 200"),
        same("healthy", [healthy.status, healthy.lastError], ["healthy", null]),
      ]);
    },
  },
  ...lifecycleJourneys,
]);

export const { journeys, integration } = byRunner(all);
