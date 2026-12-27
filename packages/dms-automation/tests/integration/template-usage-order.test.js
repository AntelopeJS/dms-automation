const assert = require("node:assert/strict");
const { DeclareProcedure } = require("@antelopejs/interface-dms-automation");
const { TemplatesController } = require("../../dist/routes/templates");

const user = { _id: "usage-order", email: "ann@example.com", name: "Ann" };
const controller = new TemplatesController();

/**
 * A graph that places a template, or an empty one.
 *
 * @param {string} [templateId] The template's id
 */
const placing = (templateId) => ({
  nodes: templateId
    ? [
        {
          id: "placed",
          kind: "group",
          templateId,
          config: {},
          ports: [{ name: "main", kind: "trigger", direction: "in" }],
          position: { x: 0, y: 0 },
        },
      ]
    : [],
  triggerEdges: [],
  dataEdges: [],
});

/**
 * The input or output step a template needs.
 *
 * @param {"groupInput" | "groupOutput"} kind The step's kind
 */
const sentinel = (kind) => ({
  id: kind,
  kind,
  config: {},
  position: { x: 0, y: 0 },
});

/**
 * Creates a template and returns its id.
 *
 * @param {string} name The template's name
 * @param {string} [placed] The id of the template its graph places
 */
async function createTemplate(name, placed) {
  const graph = placing(placed);
  const { _id } = await controller.create(user, {
    name,
    ports: [],
    subgraph: {
      ...graph,
      nodes: [sentinel("groupInput"), ...graph.nodes, sentinel("groupOutput")],
    },
  });
  return _id;
}

it("lists the procedures and templates placing a template by name, whatever their creation order", async () => {
  const used = await createTemplate("usage-order used");
  /** @type {Map<string, string>} */
  const names = new Map();
  for (const [index, name] of ["m", "z", "a"].entries()) {
    const procedureId = `usage-order.${index}`;
    await DeclareProcedure({
      id: procedureId,
      name: `usage-order ${name}`,
      enabled: false,
      graph: placing(used),
    });
    names.set(procedureId, name);
    names.set(await createTemplate(`usage-order ${name}`, used), name);
  }

  const { procedures, templates } = await controller.usages(user, used);

  assert.deepEqual(
    {
      procedures: procedures.map((usage) => names.get(usage.procedureId)),
      templates: templates.map((usage) => names.get(usage.templateId)),
    },
    { procedures: ["a", "m", "z"], templates: ["a", "m", "z"] },
  );
});
