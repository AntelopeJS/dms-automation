const { holdRuns } = require("./event-store.cjs");
const { holdProcedures } = require("./procedure-table.cjs");

/**
 * Hold these procedures and runs, as the stats reads find them.
 * @param {Parameters<typeof holdProcedures>[0]} procedures
 * @param {readonly import("./event-store.cjs").StoredRun[]} runs
 */
async function store(procedures, runs) {
  holdProcedures(procedures);
  await holdRuns(runs);
}

module.exports = { store };
