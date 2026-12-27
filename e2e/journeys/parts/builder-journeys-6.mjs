import { auto, check, list, same, text } from "../../auto.mjs";
import { createProcedure, manualLog } from "../../procs.mjs";
import { eventually, openBuilder, pathOf, procedureOf, saveState, selectNode } from "./builder-kit.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */
/** @typedef {import("../../auto.mjs").Tab} Tab */

/**
 * @param {import("../../auto.mjs").Row} procedure A stored procedure
 * @returns {string} The message of its Log step
 */
function messageOf(procedure) {
  const log = list(procedure, "graph", "nodes").find((node) => node.typeId === "log.message");
  return text(log, "config", "message");
}

const NAME = { role: "textbox", name: "Procedure name" };

/**
 * Picks a procedure in the switcher.
 *
 * @param {Tab} tab The tab on the builder
 * @param {string} name The procedure's name
 * @returns {Promise<void>}
 */
async function pick(tab, name) {
  await tab.click({ role: "button", name: "Procedures", exact: true });
  await tab.page.getByRole("option", { name }).click();
}

/**
 * The name and the save state of the procedure the bar shows, once the name is the expected one.
 *
 * @param {Tab} tab The tab on the builder
 * @param {string} name The name to wait for
 * @returns {Promise<string[]>} The name and the save state
 */
async function opened(tab, name) {
  await eventually(() => tab.value(NAME), (value) => value === name);
  return [await tab.value(NAME), await saveState(tab)];
}

/** @type {import("../../auto.mjs").Row[]} */
export const builderJourneys6 = [
  {
    id: "saving-over-a-change-made-elsewhere-asks-keep-editing-reload-or-overwrite",
    title: "saving a procedure that was saved elsewhere since it was opened asks in a dialog titled with its name: Keep editing leaves it unsaved, Reload saved version brings the other version in, and Overwrite with mine stores this tab's graph",
    entryPoint: "/modules/automation/builder, Save, PUT /procedures/:id",
    async run(/** @type {Ctx} */ ctx) {
      const name = ctx.unique("Stale");
      const id = await createProcedure(ctx, { name, graph: manualLog("mine") });
      const tab = await openBuilder(ctx, `?selected=${id}`);
      await selectNode(tab, "log");
      await tab.click({ role: "button", name: "Delay", exact: true });
      const opened = await procedureOf(ctx, id);
      await auto(ctx, "saved elsewhere", "PUT", `/procedures/${id}`, { body: { name, description: "", enabled: false, graph: manualLog("theirs"), expectedRevision: opened.revision } });
      await tab.click({ role: "button", name: "Save Ctrl S" });
      const asked = await tab.visible({ role: "dialog", name: `“${name}” was changed elsewhere` }, { timeoutMs: 15_000 });
      await ctx.verify("the dialog", [
        check("the dialog is titled with the procedure's name", asked.pass, asked.detail),
        await tab.shows(/Someone saved it since you opened it \(in another tab, or paused it from the list\)\. Reload it to get that version, losing your changes here, or overwrite it with yours\./),
        await tab.visible({ role: "button", name: "Keep editing" }),
        await tab.visible({ role: "button", name: "Reload saved version" }),
        await tab.visible({ role: "button", name: "Overwrite with mine" }),
        same("the other save stands, nothing of this tab was stored", pathOf(await procedureOf(ctx, id)), ["trigger/manual", "action/log.message"]),
        same("the stored message is the other one", messageOf(await procedureOf(ctx, id)), "theirs"),
      ]);
      await tab.click({ role: "button", name: "Keep editing" });
      await ctx.verify("Keep editing", [asked.pass ? await tab.visible({ role: "dialog", name: `“${name}” was changed elsewhere` }, { hidden: true }) : check("the dialog closed", false, "never opened"), same("still only the other version stored", messageOf(await procedureOf(ctx, id)), "theirs")]);
      await tab.click({ role: "button", name: "Save Ctrl S" });
      await tab.visible({ role: "button", name: "Reload saved version" });
      await tab.click({ role: "button", name: "Reload saved version" });
      const reloaded = await eventually(() => procedureOf(ctx, id), (p) => pathOf(p).length === 2);
      await ctx.verify("Reload saved version", [same("the stored graph is still the other version", [pathOf(reloaded), messageOf(reloaded)], [["trigger/manual", "action/log.message"], "theirs"]), same("the save state", await eventually(() => saveState(tab), (state) => state === "Saved"), "Saved")]);
      await selectNode(tab, "log");
      await tab.click({ role: "button", name: "Delay", exact: true });
      const again = await procedureOf(ctx, id);
      await auto(ctx, "saved elsewhere again", "PUT", `/procedures/${id}`, { body: { name, description: "", enabled: false, graph: manualLog("theirs again"), expectedRevision: again.revision } });
      await tab.click({ role: "button", name: "Save Ctrl S" });
      await tab.visible({ role: "button", name: "Overwrite with mine" });
      await tab.click({ role: "button", name: "Overwrite with mine" });
      const mine = await eventually(() => procedureOf(ctx, id), (p) => pathOf(p).length >= 3);
      await ctx.verify("Overwrite with mine", [same("this tab's graph, the reloaded one plus a Delay, is stored over the later save", [pathOf(mine), messageOf(mine)], [["trigger/manual", "action/log.message", "delay"], "theirs"])]);
    },
  },
  {
    id: "the-builder-reads-the-open-procedure-only-and-a-switch-keeps-the-draft-until-it-is-left",
    title: "the builder's page holds the open procedure's graph and no other; picking another one reads it, and a read that fails or Keep editing leaves the unsaved draft open; Discard leaves it; a procedure saved, left for another page and returned to shows what was saved",
    entryPoint: "/modules/automation/builder?selected=<id>, the procedure switcher",
    async run(/** @type {Ctx} */ ctx) {
      const [first, second, draft, saved] = [ctx.unique("Open"), ctx.unique("Other"), ctx.unique("Draft"), ctx.unique("Kept")];
      const id = await createProcedure(ctx, { name: first, graph: manualLog("graph of the open one") });
      const other = await createProcedure(ctx, { name: second, graph: manualLog("graph of the other one") });
      const tab = await openBuilder(ctx, `?selected=${id}`);
      const page = tab.page;
      const html = await (await page.request.get(page.url())).text();
      await ctx.verify("the page the server renders", [check("holds the open procedure's graph", html.includes("graph of the open one"), `${html.length} characters`), check("holds no other graph", !html.includes("graph of the other one"), `${html.length} characters`)]);

      await tab.fill(NAME, draft);
      const otherRead = `**/api/automation/procedures/${other}`;
      await page.route(otherRead, (route) => route.fulfill({ status: 503, body: "{}" }));
      await pick(tab, second);
      await ctx.verify("a read that fails", [tab.shows(/Couldn’t load the procedures/), same("leaves the draft open", await opened(tab, draft), [draft, "1 unsaved change"]), same("and in the URL", new URL(page.url()).searchParams.get("selected"), id)]);
      await page.unroute(otherRead);

      await pick(tab, second);
      await tab.click({ role: "button", name: "Keep editing" });
      await ctx.verify("Keep editing", [same("leaves the draft open", await opened(tab, draft), [draft, "1 unsaved change"])]);
      await pick(tab, second);
      await tab.click({ role: "button", name: "Discard", exact: true });
      await ctx.verify("Discard", [same("opens the other procedure", await opened(tab, second), [second, "Saved"]), same("and selects it in the URL", await eventually(async () => new URL(page.url()).searchParams.get("selected"), (value) => value === other), other)]);
      await pick(tab, first);
      await ctx.verify("back on the first one", [same("the discarded change is gone", await opened(tab, first), [first, "Saved"])]);

      await tab.fill(NAME, saved);
      await tab.click({ role: "button", name: "Save Ctrl S" });
      await eventually(() => procedureOf(ctx, id), (procedure) => procedure.name === saved);
      await tab.click({ role: "link", name: "Overview", exact: true });
      await tab.at(/\/modules\/automation\/overview$/);
      await page.goBack();
      await ctx.verify("Back to the builder", [same("shows what was saved", await opened(tab, saved), [saved, "Saved"])]);
    },
  },
];
