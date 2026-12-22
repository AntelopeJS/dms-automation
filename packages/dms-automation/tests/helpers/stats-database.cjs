const { Schema } = require("@antelopejs/interface-database");
const { holdRuns } = require("./event-store.cjs");

/** What the fake database holds. @type {object[]} */
let procedures = [];

Schema.list = () =>
  new Map([
    [
      "dms_automation",
      {
        instance: () => ({
          table: () => ({
            orderBy: () => ({ run: async () => procedures }),
          }),
        }),
      },
    ],
  ]);

/**
 * Hold these procedures and runs, as the stats reads find them.
 * @param {object[]} held
 * @param {readonly import("./event-store.cjs").StoredRun[]} runs
 */
async function store(held, runs) {
  procedures = held;
  await holdRuns(runs);
}

module.exports = { store };
