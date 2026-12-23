const { Schema } = require("@antelopejs/interface-database");

/** @typedef {{ _id: string } & Record<string, unknown>} StoredRow */

/** @type {readonly StoredRow[]} */
let held = [];

/** @type {string[]} */
let graphsRead = [];

/**
 * The rows by a date, those without one as they are held.
 * @param {string} key
 * @param {"asc" | "desc"} direction
 */
function sorted(key, direction) {
  const sign = direction === "desc" ? -1 : 1;
  return held.toSorted(
    (a, b) => sign * (Number(a[key] ?? 0) - Number(b[key] ?? 0)),
  );
}

/**
 * @param {StoredRow} row
 * @param {readonly string[]} fields
 */
const picked = (row, fields) =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => fields.includes(key)),
  );

const table = {
  orderBy: (
    /** @type {string} */ key,
    /** @type {"asc" | "desc"} */ direction,
  ) => ({
    pluck: (/** @type {string[]} */ ...fields) => ({
      run: async () => sorted(key, direction).map((row) => picked(row, fields)),
    }),
  }),
  getAll: (/** @type {string[]} */ ids) => ({
    run: async () => {
      graphsRead.push(...ids);
      return held
        .filter(({ _id }) => ids.includes(_id))
        .map((row) => ({ ...row }));
    },
  }),
};

Schema.list = () =>
  new Map([["dms_automation", { instance: () => ({ table: () => table }) }]]);

/** @param {readonly StoredRow[]} rows */
function holdProcedures(rows) {
  held = rows;
}

/**
 * The procedures whose graph `work` reads from the store.
 * @param {() => Promise<unknown>} work
 */
async function graphsReadBy(work) {
  graphsRead = [];
  await work();
  return graphsRead.toSorted();
}

module.exports = { graphsReadBy, holdProcedures };
