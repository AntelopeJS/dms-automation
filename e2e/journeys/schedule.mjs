import { byRunner, guarded } from "../guard.mjs";
import { auto, check, isRow, list, pick, same, text } from "../auto.mjs";
import { action, chain, clearLedger, createProcedure, ledger, runsOfProcedure, statusIs, trigger, withConfig } from "../procs.mjs";
import { nextFire } from "./parts/cron-reference.mjs";
import { wordingJourneys } from "./parts/schedule-wording.mjs";
import { cronGraph, enabledProcedure, issueLines, issuesOf, payloadOf, runDetail, runsUntil, saveGraph, storeEnabled, summaryUntil, triggerGraph } from "./parts/triggers-common.mjs";

/** @typedef {import("../auto.mjs").Ctx} Ctx */

const INVALID = (/** @type {string} */ cron) => `error cronInvalid invalid cron expression: "${cron}"`;

const all = guarded([
  {
    id: "a-schedule-must-be-a-valid-cron-expression",
    integration: true,
    title: "a schedule trigger refuses what is not a cron expression with invalid cron expression: \"<value>\"; an invalid schedule cannot be enabled but a draft can hold it",
    entryPoint: "POST /procedures/validate, POST /procedures/import, PUT /procedures/:id/enabled",
    async run(/** @type {Ctx} */ ctx) {
      const empty = issueLines(await issuesOf(ctx, cronGraph(""), { enabled: true }));
      const emptyDraft = issueLines(await issuesOf(ctx, cronGraph(""), { enabled: false }));
      const numeric = issueLines(await issuesOf(ctx, chain([trigger("t", "schedule.cron", { cron: 5 }), action("log", "log.message", { message: "x" })]), { enabled: true }));
      const draftBad = issueLines(await issuesOf(ctx, cronGraph("nope"), { enabled: false }));
      await ctx.verify("empty, not text, and draft", [
        same("an empty schedule blocks enabling", empty, ["error missingField Schedule (cron expression) is empty"]),
        same("an empty schedule only warns on a draft", emptyDraft, ["warning missingField Schedule (cron expression) is empty"]),
        same("a number is not an expression", numeric, [INVALID("")]),
        same("an invalid expression is an error even on a draft", draftBad, [INVALID("nope")]),
      ]);
      const name = ctx.unique("Bad schedule");
      const id = await createProcedure(ctx, { name, graph: cronGraph("every day") });
      const refusal = await auto(ctx, "enable the invalid schedule", "PUT", `/procedures/${id}/enabled`, { body: { enabled: true } });
      const draft = await auto(ctx, "read the draft", "GET", `/procedures/${id}`);
      await ctx.verify("an invalid schedule cannot be enabled", [
        same("the draft keeps the expression", text(list(draft.body, "graph", "nodes")[0], "config", "cron"), "every day"),
        statusIs(refusal, 400, "enabling answers 400"),
        same("the refusal message", text(refusal.body, "message"), "$dms_automation.api.graphHasErrors"),
        same("the refusal lists the problem", issueLines(list(refusal.body, "issues")), [INVALID("every day")]),
        same("it is still a draft", pick(draft.body, "enabled"), false),
      ]);
      const fixed = await saveGraph(ctx, id, cronGraph("*/5 * * * *"), { enabled: true, name });
      const row = await summaryUntil(ctx, id, (candidate) => candidate.enabled === true);
      await ctx.verify("a valid expression saves enabled", [statusIs(fixed, 200, "saving answers 200"), same("enabled", row.enabled, true), same("healthy", row.status, "healthy")]);
    },
  },
  {
    id: "a-schedule-shows-its-next-run",
    integration: true,
    title: "a saved schedule trigger reports the next time it fires (server time zone), and a trigger that is not a schedule reports none",
    entryPoint: "GET /procedures/:id/triggers",
    async run(/** @type {Ctx} */ ctx) {
      await withConfig(ctx, { TZ: "UTC" }, async () => {
        const crons = ["0 9 * * 1", "*/15 * * * *", "0 0 1 * *", "30 8 * * 1-5", "0 0 13 * 5", "0 0 * * 7", "15 14 1 jan *", "*/5 9-10 * * *"];
        const results = [];
        for (const cron of crons) {
          const id = await createProcedure(ctx, { name: ctx.unique("Next"), graph: cronGraph(cron) });
          const before = new Date();
          const answer = await auto(ctx, `triggers of ${cron}`, "GET", `/procedures/${id}/triggers`);
          const trig = list(answer.body, "triggers")[0] ?? {};
          const expected = [before, new Date()].map((from) => nextFire(cron, from)?.toISOString() ?? null);
          results.push(check(`next run of ${cron}`, expected.some((next) => trig.nextAt === next), `expected ${expected.join(" or ")}, got ${String(trig.nextAt)}`), same(`${cron} keeps its expression and names the time zone`, [trig.cron, trig.timeZone], [cron, "UTC"]));
        }
        await ctx.verify("the next run follows the schedule", results);
        const noScheduleId = await createProcedure(ctx, { name: ctx.unique("No next"), graph: triggerGraph("manual", {}) });
        const manual = list((await auto(ctx, "triggers of a manual", "GET", `/procedures/${noScheduleId}/triggers`)).body, "triggers")[0] ?? {};
        await ctx.verify("a trigger that is not a schedule has no next run", [same("nextAt", manual.nextAt, null)]);
      });
    },
  },
  {
    id: "an-invalid-schedule-in-an-enabled-procedure-is-failing-with-the-reason",
    title: "an enabled procedure whose schedule cannot be armed is Failing, never ran, and the reason shows after Trigger not armed: on the Procedures page, the Overview and in the API; the Needs attention list has no run to open",
    entryPoint: "GET /procedures/summary, GET /stats/attention, GET /stats/health, /modules/automation/procedures, /modules/automation/overview",
    async run(/** @type {Ctx} */ ctx) {
      const bad = await storeEnabled(ctx, "Stored bad schedule", cronGraph("every day at nine"));
      const good = await storeEnabled(ctx, "Stored good schedule", cronGraph("0 9 * * 1"));
      await ctx.restartBackend();
      const row = await summaryUntil(ctx, bad, (candidate) => candidate.status === "failing");
      const fine = await summaryUntil(ctx, good, (candidate) => candidate.status !== undefined);
      await ctx.verify("the API", [
        same("the invalid schedule is failing", row.status, "failing"),
        same("its last error", row.lastError, 'invalid cron expression: "every day at nine"'),
        same("the reason as the pages word it", row.statusDetail, { key: "dms_automation.procedures.detail.triggerError", params: { error: { key: "dms_automation.editor.problems.codes.cronInvalid", params: { cron: "every day at nine" } } } }),
        same("it never ran", [row.runs, row.lastRunAt], [0, null]),
        same("the valid schedule is healthy", fine.status, "healthy"),
      ]);
      const attention = list((await auto(ctx, "needs attention", "GET", "/stats/attention")).body, "items");
      const health = (await auto(ctx, "health", "GET", "/stats/health")).body;
      await ctx.verify("Needs attention and the banner", [
        same("one procedure needs attention", attention.map((item) => text(item, "name")), ["Stored bad schedule"]),
        same("its arm error", pick(attention[0], "armError"), { code: "cronInvalid", params: { cron: "every day at nine" }, message: 'invalid cron expression: "every day at nine"' }),
        same("no last failure to open", pick(attention[0], "lastRunId"), null),
        same("the banner's title counts one", pick(health, "title", "key"), "dms_automation.health.failing"),
        same("the banner has nothing to open for a procedure that never ran", list(health, "actions").map((entry) => text(entry, "label")), []),
      ]);
      const tab = await ctx.tab("admin");
      await tab.signIn("admin");
      await tab.goto("/modules/automation/procedures");
      await ctx.verify("the Procedures page", [
        await tab.shows(/Stored bad schedule\s+Failing\s+Trigger not armed: “every day at nine” is not a valid schedule \(cron expression\)\./),
        await tab.shows(/Stored good schedule\s+Healthy/),
      ]);
      await tab.goto("/modules/automation/overview");
      await ctx.verify("the Overview", [
        await tab.shows(/1 procedure failing/),
        await tab.shows(/Stored bad schedule · failing since — · Trigger not armed: “every day at nine” is not a valid schedule \(cron expression\)\./),
        await tab.shows(/Open last failure/, { not: true, timeoutMs: 2000 }),
      ]);
    },
  },
  {
    id: "an-enabled-schedule-fires-runs-and-stops-when-paused-or-edited",
    integration: true,
    title: "an enabled schedule starts a run on each occurrence with {firedAt} as its payload; pausing, deleting or editing it stops the old schedule",
    entryPoint: "PUT /procedures/:id/enabled, PUT /procedures/:id, GET /procedures/:id/runs, GET /runs/:id",
    async run(/** @type {Ctx} */ ctx) {
      const { id } = await enabledProcedure(ctx, { name: ctx.unique("Every two seconds"), graph: cronGraph("*/2 * * * * *") });
      const runs = await runsUntil(ctx, id, 2, 12_000);
      const first = await runDetail(ctx, text(runs.at(-1), "_id"));
      const parsed = payloadOf(first);
      const payload = isRow(parsed) ? parsed : {};
      const started = new Date(String(first.startedAt)).getTime();
      await ctx.verify("occurrences start runs", [
        check("two runs within 12 seconds", runs.length >= 2, runs.length),
        same("the payload holds firedAt only", Object.keys(payload), ["firedAt"]),
        check("firedAt is an ISO instant on an even second near the run", new Date(String(payload.firedAt)).getUTCSeconds() % 2 === 0 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(String(payload.firedAt)) && Math.abs(new Date(String(payload.firedAt)).getTime() - started) < 3000, String(payload.firedAt)),
        same("the trigger type", text(first, "trigger", "typeId"), "schedule.cron"),
        same("the run's kind", first.kind, "run"),
        same("it succeeded", first.status, "ok"),
        same("the occurrences are two seconds apart", [...new Set(runs.slice(0, 3).map((run, index, all) => (index === 0 ? 2000 : new Date(String(all[index - 1]?.startedAt)).getTime() - new Date(String(run.startedAt)).getTime())).map((gap) => Math.round(gap / 1000)))].sort((x, y) => x - y), [2]),
      ]);

      const pause = await auto(ctx, "pause", "PUT", `/procedures/${id}/enabled`, { body: { enabled: false } });
      await new Promise((resolve) => setTimeout(resolve, 500));
      const frozen = (await runsOfProcedure(ctx, id)).length;
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const later = (await runsOfProcedure(ctx, id)).length;
      await ctx.verify("pausing stops the schedule", [statusIs(pause, 200, "pausing answers 200"), same("no run in five seconds", later, frozen)]);

      const resume = await auto(ctx, "resume", "PUT", `/procedures/${id}/enabled`, { body: { enabled: true } });
      await runsUntil(ctx, id, frozen + 1, 8000);
      const edit = await saveGraph(ctx, id, cronGraph("0 0 1 1 *"), { enabled: true, name: text((await auto(ctx, "read name", "GET", `/procedures/${id}`)).body, "name") });
      await new Promise((resolve) => setTimeout(resolve, 500));
      const afterEdit = (await runsOfProcedure(ctx, id)).length;
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const settled = (await runsOfProcedure(ctx, id)).length;
      await ctx.verify("editing the expression replaces the schedule", [statusIs(resume, 200, "resuming answers 200"), statusIs(edit, 200, "saving answers 200"), check("a run started after resuming", afterEdit > frozen, `${frozen} -> ${afterEdit}`), same("the old schedule no longer fires", settled, afterEdit)]);

      await clearLedger(ctx);
      const second = await enabledProcedure(ctx, { name: ctx.unique("Deleted schedule"), graph: chain([trigger("t", "schedule.cron", { cron: "*/2 * * * * *" }), action("tick", "verify.tick", { key: "deleted" })]) });
      await runsUntil(ctx, second.id, 1, 8000);
      const removed = await auto(ctx, "delete", "DELETE", `/procedures/${second.id}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const atDelete = Number((await ledger(ctx)).counters["tick:deleted"]);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const lateCount = Number((await ledger(ctx)).counters["tick:deleted"]);
      await ctx.verify("deleting stops the schedule", [statusIs(removed, 200, "delete answers 200"), check("it had fired", atDelete >= 1, atDelete), same("no step ran after the delete", lateCount, atDelete)]);
    },
  },
  ...wordingJourneys,
]);

export const { journeys, integration } = byRunner(all);
