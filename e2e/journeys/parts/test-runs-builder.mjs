import { auto, check, list, pick, same, text } from "../../auto.mjs";
import { clearLedger, createProcedure, ledger, manualLog, statusIs } from "../../procs.mjs";
import { ofKind, payloadOf, runDetail, saveGraph } from "./triggers-common.mjs";
import { steps, test } from "./test-runs-kit.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */

export const builderJourneys = [
  {
    id: "a-test-run-can-be-run-again-and-is-stored-as-a-test",
    integration: true,
    title: "re-running a test runs again the draft that test ran, not the saved graph, from the same trigger with the same payload, stored as a test; its confirmation names the steps that act for real",
    entryPoint: "GET /runs/:id/rerun-confirm, POST /runs/:id/rerun",
    async run(/** @type {Ctx} */ ctx) {
      const id = await createProcedure(ctx, { name: ctx.unique("Retest"), graph: manualLog("saved") });
      const draft = steps([["pay", "verify.effect-nodry", { label: "retest" }, "Pay"], ["note", "log.message", { message: "the draft" }]]);
      const first = await test(ctx, id, draft, { payload: { attempt: 1 }, confirmRealEffects: true });
      const firstId = text(first.body, "runId");
      const confirm = await auto(ctx, "re-run confirmation", "GET", `/runs/${firstId}/rerun-confirm`);
      await saveGraph(ctx, id, manualLog("edited since"), { name: text((await auto(ctx, "name", "GET", `/procedures/${id}`)).body, "name") });
      await clearLedger(ctx);
      const again = await auto(ctx, "re-run the test", "POST", `/runs/${firstId}/rerun`);
      const secondId = text(again.body, "runId");
      const second = await runDetail(ctx, secondId);
      const afterwards = await ledger(ctx);
      const logs = list((await auto(ctx, "logs", "GET", `/runs/${secondId}/logs`)).body, "entries").map((entry) => text(entry, "message"));
      await ctx.verify("the re-run of a test", [
        statusIs(confirm, 200, "the confirmation answers 200"),
        same("it is worded as a test re-run", [pick(confirm.body, "title"), pick(confirm.body, "confirmLabel")], ["$dms_automation.runs.retestConfirmTitle", "$dms_automation.runs.retest"]),
        same("it names the step that acts for real", JSON.stringify(pick(confirm.body, "impact")).includes("Fixture verify.effect-nodry"), true),
        statusIs(again, 200, "the re-run answers 200"),
        check("it is a new run", secondId !== "" && secondId !== firstId, secondId),
        same("it is stored as a test", second.kind, "test"),
        same("it ran the draft, not the edited graph", [logs.includes("the draft"), logs.includes("edited since")], [true, false]),
        same("with the same payload and trigger", [payloadOf(second), second.triggerNodeId], [{ attempt: 1 }, "t"]),
        same("the step that acts for real ran with ctx.dryRun true", ofKind(afterwards.entries, "execute").map((entry) => [entry.label, entry.ctxDryRun]), [["retest", true]]),
      ]);
    },
  },
];
