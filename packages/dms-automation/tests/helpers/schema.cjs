const { Schema } = require("@antelopejs/interface-database");

/** Stub the `dms_automation` schema with an empty table so models can load without a DB. */
function stubSchema() {
  Schema.list = () =>
    new Map([["dms_automation", { instance: () => ({ table: () => ({}) }) }]]);
}

module.exports = { stubSchema };
