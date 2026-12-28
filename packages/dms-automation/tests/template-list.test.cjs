const assert = require("node:assert/strict");
const { test } = require("node:test");
const { HTTPResult } = require("@antelopejs/interface-api");
const { Schema } = require("@antelopejs/interface-database");

/** @param {string} [templateId] The template the graph places, if any */
const graph = (templateId) =>
  JSON.stringify({
    nodes: templateId
      ? [
          {
            id: "placed",
            kind: "group",
            templateId,
            ports: [],
            config: {},
            position: { x: 0, y: 0 },
          },
        ]
      : [],
    triggerEdges: [],
    dataEdges: [],
  });

const port = { name: "main", kind: "trigger", direction: "in" };
const rows = [
  { _id: "oldest", name: "B", updated_at: 1, subgraph: graph() },
  {
    _id: "host",
    name: "A",
    icon: "i-ph-bell",
    ports: JSON.stringify([port]),
    updated_at: 2,
    subgraph: graph("used"),
  },
  { _id: "used", name: "C", updated_at: 3, subgraph: graph() },
];

let reads = 0;
let graphReads = 0;
let procedureReads = 0;

/**
 * A query answering `found`, counted when it runs.
 * @param {Partial<(typeof rows)[number]>[]} found
 */
const query = (found) => ({
  slice: (/** @type {number} */ offset, /** @type {number} */ count) =>
    query(found.slice(offset, offset + count)),
  pluck: (/** @type {string[]} */ ...fields) =>
    query(
      found.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([field]) => fields.includes(field)),
        ),
      ),
    ),
  run: async () => {
    reads += 1;
    graphReads += found.filter((row) => row.subgraph).length;
    return found;
  },
});

const table = {
  count: () => ({ run: async () => rows.length }),
  orderBy: (
    /** @type {"name" | "updated_at"} */ key,
    /** @type {"asc" | "desc"} */ direction,
  ) => {
    const ascending = rows.toSorted((a, b) => (a[key] < b[key] ? -1 : 1));
    return query(direction === "asc" ? ascending : ascending.toReversed());
  },
};

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => table }) }]]);

const { ProcedureModel } = require("../dist/db/models/procedure.model.js");
const { TemplatesController } = require("../dist/routes/templates.js");

ProcedureModel.prototype.rows = async () => {
  procedureReads += 1;
  return [];
};

void test("a page of the template list reads the templates once, and counts the usages of those on other pages", async () => {
  const listed = [];
  for (const page of ["0", "1", "2"]) {
    reads = 0;
    const { results, total } = await new TemplatesController().list(
      {},
      page,
      "1",
    );
    listed.push({
      templates: results.map(({ _id, usageCount }) => [_id, usageCount]),
      total,
      reads,
    });
  }
  assert.deepEqual(listed, [
    { templates: [["used", 1]], total: 3, reads: 1 },
    { templates: [["host", 0]], total: 3, reads: 1 },
    { templates: [["oldest", 0]], total: 3, reads: 1 },
  ]);
});

void test("the fields asked for are those of the whole templates, page by page, without reading a graph or a procedure", async () => {
  const controller = new TemplatesController();
  for (const [page, limit] of [[], ["0", "2"], ["1", "2"], ["2", "2"]]) {
    const whole = await controller.list({}, page, limit);
    reads = graphReads = procedureReads = 0;
    const cut = await controller.list({}, page, limit, "name,icon,ports");
    assert.deepEqual(cut, {
      ...whole,
      results: whole.results.map(({ _id, name, icon, ports }) => ({
        _id,
        name,
        icon,
        ports,
      })),
    });
    assert.deepEqual(
      { reads, graphReads, procedureReads },
      { reads: 1, graphReads: 0, procedureReads: 0 },
    );
  }
  const { results } = await controller.list({}, "1", "1", "ports");
  assert.deepEqual(results, [{ _id: "host", ports: [port] }]);
});

void test("a template field that is not served alone, or an empty list of them, is a 400", async () => {
  for (const fields of ["name,subgraph", "constructor", "name,", true]) {
    await assert.rejects(
      async () =>
        await new TemplatesController().list({}, undefined, undefined, fields),
      (error) => error instanceof HTTPResult && error.getStatus() === 400,
      String(fields),
    );
  }
});
