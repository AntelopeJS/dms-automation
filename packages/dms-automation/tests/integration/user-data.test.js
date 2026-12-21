const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { GetModel } = require("@antelopejs/interface-database-decorators");
const { ExecuteHooks, Hook } = require("@antelopejs/interface-dms");
const {
  assertUserDataContract,
} = require("@antelopejs/interface-dms/user-data-contract");
const {
  DeclareProcedure,
  RunProcedure,
} = require("@antelopejs/interface-dms-automation");
const { ProcedureModel } = require("../../dist/db/models/procedure.model");
const {
  AutomationTemplate,
  Procedure,
  ProcedureRun,
  TypeSwitch,
} = require("../../dist/db/tables");
const { ProceduresController } = require("../../dist/routes/procedures");
const { DATABASE_NAME } = require("../../dist/types/constants");

/**
 * Declares an enabled procedure whose manual trigger runs one action, fed
 * from the trigger payload as a member's data reaches a run.
 *
 * @param {string} typeId The action type
 * @param {import("@antelopejs/interface-dms-automation").JsonObject} config The action's other inputs
 * @param {string} [field] The input the payload key of the same name feeds
 * @returns {Promise<string>} The procedure's id
 */
async function declareStep(typeId, config, field) {
  const id = `user-data-contract.${randomUUID()}`;
  await DeclareProcedure({
    id,
    name: id,
    enabled: true,
    graph: {
      nodes: [
        {
          id: "t",
          kind: "trigger",
          typeId: "manual",
          config: {},
          position: { x: 0, y: 0 },
        },
        { id: "a", kind: "action", typeId, config, position: { x: 200, y: 0 } },
      ],
      triggerEdges: [{ id: "e", from: { node: "t" }, to: { node: "a" } }],
      dataEdges: field
        ? [
            {
              id: "d",
              from: { node: "t", port: field },
              to: { node: "a", field },
            },
          ]
        : [],
    },
  });
  return id;
}

it("erases every row naming a deleted member: the runs naming them in their trigger payload, error message or log values, and their pause of a procedure", async () => {
  await assertUserDataContract({
    userData: "erased",
    tables: [Procedure, ProcedureRun, AutomationTemplate, TypeSwitch],
    async store({ userId, email, name }) {
      const quiet = await declareStep("log.message", { message: "hello" });
      await RunProcedure(quiet, { payload: { member: userId } });
      const failing = await declareStep("http.request", {}, "url");
      await RunProcedure(failing, { payload: { url: `not a url ${email}` } });
      const logging = await declareStep(
        "log.message",
        { message: "sent" },
        "value",
      );
      await RunProcedure(logging, { payload: { value: { to: [email] } } });
      await new ProceduresController().setEnabled(
        { _id: userId, email, name },
        quiet,
        { enabled: false },
      );
    },
  });
});

it("forgets the name on a pause recorded before pauses kept the member's id when any member is deleted, and keeps the pause of a member still there", async () => {
  const procedures = GetModel(ProcedureModel, DATABASE_NAME);
  const unattributed = await declareStep("log.message", { message: "hello" });
  await procedures.update(unattributed, {
    enabled: false,
    pausedAt: new Date(),
    pausedBy: "Ann Before",
  });
  const attributed = await declareStep("log.message", { message: "hello" });
  await new ProceduresController().setEnabled(
    { _id: randomUUID(), email: "bob@example.com", name: "Bob Stays" },
    attributed,
    { enabled: false },
  );

  await ExecuteHooks(Hook.USER_DELETED, {
    userId: randomUUID(),
    email: `${randomUUID()}@example.com`,
    tenantIds: [],
    reason: "self",
  });

  assert.equal((await procedures.get(unattributed))?.pausedBy, null);
  assert.equal((await procedures.get(attributed))?.pausedBy, "Bob Stays");
});
