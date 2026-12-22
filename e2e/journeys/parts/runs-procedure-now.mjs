import { auto, pick, same } from "../../auto.mjs";
import { runNow, runOf, statusIs, until } from "../../procs.mjs";
import { graphWithMessage, idsOf, insertRuns, MS_PER_HOUR, runDocument, runTable, saveGraph, twoStepProcedure, withRuns } from "./runs-common.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */
/** @typedef {import("../../auto.mjs").Row} Row */

/**
 * @param {Ctx} ctx The journey
 * @param {number} count How many runs the list must hold
 * @returns {Promise<Row[]>} Every stored run document, once the list reads them all
 */
async function storedRuns(ctx, count) {
  await until(
    () => runTable(ctx),
    ({ total }) => total === count,
  );
  return await withRuns(ctx, (runs) => runs.find({}, { sort: { _id: 1 } }).toArray());
}

/**
 * @param {Ctx} ctx The journey
 * @param {string} id The procedure
 * @returns {Promise<unknown>} The procedure as it is saved
 */
async function savedProcedure(ctx, id) {
  return (await auto(ctx, "read the procedure", "GET", `/procedures/${id}`)).body;
}

/**
 * @param {Ctx} ctx The journey
 * @param {string} id The procedure
 * @param {string} name Its new name
 * @returns {Promise<import("../../auto.mjs").Answer>} The answer
 */
async function rename(ctx, id, name) {
  const saved = await savedProcedure(ctx, id);
  return await auto(ctx, `rename to ${name}`, "PUT", `/procedures/${id}`, {
    body: { name, description: "", enabled: true, graph: pick(saved, "graph"), expectedRevision: pick(saved, "revision") },
  });
}

/**
 * @param {Row[]} rows Rows of the run list
 * @param {string} field A column
 * @param {string[]} ids Run ids
 * @returns {unknown[]} The column's value of each of these runs, null when it has none
 */
function valuesOf(rows, field, ids) {
  return ids.map((id) => rows.find((row) => row._id === id)?.[field] ?? null);
}

export const procedureNowJourneys = [
  {
    id: "renaming-a-procedure-renames-its-old-runs-without-writing-to-them",
    integration: true,
    title: "after a rename the runs already stored show, sort and are searched by the new name, in the list and in their trace, and no stored run changed",
    entryPoint: "PUT /procedures/:id, GET /tables/runs/list, GET /runs/:id",
    async run(/** @type {Ctx} */ ctx) {
      const first = await twoStepProcedure(ctx, "Alpha é");
      const second = await twoStepProcedure(ctx, "Middle");
      const run = (await runNow(ctx, first, {})).runId;
      const other = (await runNow(ctx, second, {})).runId;
      const stored = await storedRuns(ctx, 2);
      const byName = { sortKey: "procedureName", sortDirection: "asc" };
      const before = await runTable(ctx, byName);
      const renamed = await rename(ctx, first, "Zulu 日本");
      const after = await runTable(ctx, byName);
      const down = await runTable(ctx, { ...byName, sortDirection: "desc", limit: 1 });
      const found = await runTable(ctx, { search: "zulu 日" });
      const gone = await runTable(ctx, { search: "alpha" });
      const trace = await runOf(ctx, run);
      await ctx.verify("an old run follows the rename", [
        statusIs(renamed, 200, "rename"),
        same("by name before", idsOf(before.rows), [run, other]),
        same("by name after", idsOf(after.rows), [other, run]),
        same("the first page of one, from the last name", [idsOf(down.rows), down.total], [[run], 2]),
        same("the names in the list", valuesOf(after.rows, "procedureName", [run, other]), ["Zulu 日本", "Middle"]),
        same("a search finds the new name", [idsOf(found.rows), found.total], [[run], 1]),
        same("and no longer the old one", gone.total, 0),
        same("the trace", trace.procedureName, "Zulu 日本"),
        same("no stored run changed", await storedRuns(ctx, 2), stored),
      ]);
    },
  },
  {
    id: "a-new-version-marks-its-older-runs-without-writing-to-them",
    integration: true,
    title: "after a new version is saved the runs of the older ones say so, a run an earlier release marked with a version now passed included, and no stored run changed",
    entryPoint: "PUT /procedures/:id, GET /tables/runs/list, GET /runs/:id",
    async run(/** @type {Ctx} */ ctx) {
      const id = await twoStepProcedure(ctx, "Versions");
      const marked = { ...runDocument({ procedureId: id, procedureName: "Versions", startedAt: new Date(Date.now() - MS_PER_HOUR), procedureVersion: 1 }), procedureCurrentVersion: 2 };
      await insertRuns(ctx, [marked]);
      const markedId = String(marked._id);
      const old = (await runNow(ctx, id, {})).runId;
      for (const message of ["two", "three"]) {
        const saved = await savedProcedure(ctx, id);
        await saveGraph(ctx, `save ${message}`, id, { name: "Versions", revision: pick(saved, "revision") }, graphWithMessage(saved, "a", message));
      }
      const current = (await runNow(ctx, id, {})).runId;
      const stored = await storedRuns(ctx, 3);
      const { rows } = await runTable(ctx);
      const older = { key: "dms_automation.runs.olderVersion", params: { version: 1, current: 3 } };
      await ctx.verify("old runs name the version saved since", [
        same("in the list", valuesOf(rows, "versionText", [current, old, markedId]), [null, older, older]),
        same("in the trace of an old run", pick(await runOf(ctx, old), "procedureCurrentVersion"), 3),
        same("in the trace of the run marked before", pick(await runOf(ctx, markedId), "procedureCurrentVersion"), 3),
        same("not in the trace of the last one", pick(await runOf(ctx, current), "procedureCurrentVersion"), undefined),
      ]);
      const saved = await savedProcedure(ctx, id);
      await saveGraph(ctx, "save four", id, { name: "Versions", revision: pick(saved, "revision") }, graphWithMessage(saved, "a", "four"));
      await ctx.verify("a fourth version", [
        same("marks the last run too", valuesOf((await runTable(ctx)).rows, "versionText", [current]), [{ ...older, params: { version: 3, current: 4 } }]),
        same("no stored run changed", await storedRuns(ctx, 3), stored),
      ]);
    },
  },
  {
    id: "deleting-a-procedure-keeps-its-last-name-and-version-on-its-runs-without-writing-to-them",
    integration: true,
    title: "the runs of a deleted procedure all show the last name one of them was stored with, sort and are searched by it, those of an older version say so, and no stored run changed",
    entryPoint: "DELETE /procedures/:id, GET /tables/runs/list, GET /runs/:id",
    async run(/** @type {Ctx} */ ctx) {
      const id = await twoStepProcedure(ctx, "First name");
      const kept = await twoStepProcedure(ctx, "Kept");
      const old = (await runNow(ctx, id, {})).runId;
      await rename(ctx, id, "Last name");
      const saved = await savedProcedure(ctx, id);
      await saveGraph(ctx, "save a second version", id, { name: "Last name", revision: pick(saved, "revision") }, graphWithMessage(saved, "a", "two"));
      const last = (await runNow(ctx, id, {})).runId;
      const other = (await runNow(ctx, kept, {})).runId;
      const stored = await storedRuns(ctx, 3);
      const deleted = await auto(ctx, "delete", "DELETE", `/procedures/${id}`);
      const after = await runTable(ctx, { sortKey: "procedureName", sortDirection: "desc" });
      const found = await runTable(ctx, { search: "last name" });
      const trace = await runOf(ctx, old);
      await ctx.verify("the runs outlive the procedure", [
        statusIs(deleted, 200, "delete"),
        same("the names in the list", valuesOf(after.rows, "procedureName", [old, last, other]), ["Last name", "Last name", "Kept"]),
        same("sorted by it, the newest first within a name", idsOf(after.rows), [last, old, other]),
        same("a search finds both", [idsOf(found.rows), found.total], [[last, old], 2]),
        same("the older run says so in the list", valuesOf(after.rows, "versionText", [old, last]), [{ key: "dms_automation.runs.olderVersion", params: { version: 1, current: 2 } }, null]),
        same("the trace names it, its last version and no procedure to open", [trace.procedureName, trace.procedureCurrentVersion, trace.procedure], ["Last name", 2, null]),
        same("no stored run changed", await storedRuns(ctx, 3), stored),
      ]);
    },
  },
];
