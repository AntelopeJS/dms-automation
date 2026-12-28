const { setTimeout: pause } = require("node:timers/promises");
const { ImplementInterface } = require("@antelopejs/interface-core");
const eventStore = require("@antelopejs/interface-event-store");
const {
  CreateMemoryProvider,
} = require("../../node_modules/@antelopejs/interface-event-store/dist/tests/helpers/memory-provider.js");
const {
  procedureRuns,
} = require("../../dist/db/models/procedure_run.model.js");

/** @typedef {import("../../dist/db/tables/procedure_run.table.js").ProcedureRun} ProcedureRun */
/** @typedef {Partial<ProcedureRun> & { _id: string }} StoredRun */

/** The contract's own store in memory: an appended run is readable later. */
const memory = CreateMemoryProvider();

/** How many reads, counts and aggregates the store answered. */
let answered = 0;

/**
 * How many calls `work` makes to read the store.
 * @param {() => Promise<unknown>} work
 */
async function readsOf(work) {
  const before = answered;
  await work();
  return answered - before;
}

/** @type {string[]} */
let filters = [];

/**
 * The filters `work` reads the store with, as JSON.
 * @param {() => Promise<unknown>} work
 */
async function filtersOf(work) {
  filters = [];
  await work();
  return filters;
}

/** How long an appended run waits before the store takes it. */
let lateByMs = 0;

ImplementInterface(eventStore, {
  internal: {
    ...memory,
    read: async (selection, page) => {
      answered += 1;
      filters.push(JSON.stringify(selection.filter));
      return await memory.read(selection, page);
    },
    count: async (selection, limit) => {
      answered += 1;
      return await memory.count(selection, limit);
    },
    aggregate: async (selection, request) => {
      answered += 1;
      filters.push(JSON.stringify(selection.filter));
      return await memory.aggregate(selection, request);
    },
    append: async (partition, events) => {
      if (lateByMs === 0) return await memory.append(partition, events);
      setTimeout(() => void memory.append(partition, events), lateByMs);
    },
  },
});

eventStore.OfferNewestOfEach(async (selection, request) => {
  answered += 1;
  return await memory.readNewestOfEach(selection, request);
});

/**
 * Make the runs appended from now on readable this much later.
 * @param {number} ms
 */
function delayReads(ms) {
  lateByMs = ms;
}

/** Every run reads return, the newest first. */
async function readableRuns() {
  const { events } = await eventStore
    .GetEventStream(
      require("../../dist/db/tables/procedure_run.table.js").ProcedureRun,
    )
    .read({ limit: 1000 });
  return events;
}

/**
 * Wait until reads return this many runs.
 * @param {number} count
 */
async function untilReadable(count) {
  while ((await procedureRuns.count({})) !== count) await pause(2);
}

/**
 * Hold these runs and no other, and wait until reads return them.
 * @param {readonly StoredRun[]} runs
 */
async function holdRuns(runs) {
  await memory.purge({ stream: "procedure_runs", filter: [] });
  await memory.append({ stream: "procedure_runs" }, runs);
  await untilReadable(runs.length);
}

module.exports = {
  delayReads,
  filtersOf,
  holdRuns,
  memory,
  readableRuns,
  readsOf,
  untilReadable,
};
