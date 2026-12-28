const assert = require("node:assert/strict");
const { test } = require("node:test");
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

const rows = [
  { _id: "oldest", name: "B", updated_at: 1, subgraph: graph() },
  { _id: "host", name: "A", updated_at: 2, subgraph: graph("used") },
  { _id: "used", name: "C", updated_at: 3, subgraph: graph() },
];

let reads = 0;

/**
 * A query answering `found`, counted when it runs.
 * @param {typeof rows} found
 */
const query = (found) => ({
  slice: (/** @type {number} */ offset, /** @type {number} */ count) =>
    query(found.slice(offset, offset + count)),
  run: async () => {
    reads += 1;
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

ProcedureModel.prototype.rows = async () => [];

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
