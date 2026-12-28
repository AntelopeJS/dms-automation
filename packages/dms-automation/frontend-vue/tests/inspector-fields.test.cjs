const assert = require("node:assert/strict");
const { test } = require("node:test");
const { vue, mountComponent } = require("./helpers/builder.cjs");
const NodeInspector =
  require("../app/components/Editor/NodeInspector.vue").default;
const SchemaTable =
  require("../app/components/Catalog/SchemaTable.vue").default;
const { codeSpans } = require("../app/utils/codeSpans.ts");
const { isUnknownIcon } = require("../app/components/IconPicker.vue");

Object.assign(globalThis, {
  useI18n: () => ({
    t: (/** @type {string} */ key, /** @type {object} */ params) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
    te: () => false,
  }),
  useTranslation: () => ({ processI18n: String }),
  useRegionalFormat: () => ({ dateTimeFormat: () => ({ format: String }) }),
});

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown} Whether the value is a listener.
 */
function isListener(value) {
  return value instanceof Function;
}

/** @param {unknown} handler @param {...unknown} args */
function call(handler, ...args) {
  assert.ok(isListener(handler));
  handler(...args);
}

/**
 * The inspector on a step with one setting, and the values it stores.
 * @param {Record<string, unknown>} property
 * @param {unknown} value
 */
function inspect(property, value) {
  const node = {
    id: "n",
    kind: "action",
    typeId: "t.one",
    config: { setting: value },
    position: { x: 0, y: 0 },
  };
  /** @type {unknown[]} */
  const stored = [];
  const inspector = mountComponent(NodeInspector, {
    node,
    dataEdges: [],
    triggerType: null,
    actionType: {
      id: "t.one",
      name: "One",
      inputSchema: { type: "object", properties: { setting: property } },
    },
    dataNodeTypes: [],
    nodeKinds: [],
    "onUpdate:node": (/** @type {typeof node} */ next) => {
      stored.push(next.config.setting);
      inspector.props.node = next;
    },
  });
  const field = () => inspector.all("DmsInputTextarea")[0]?.props ?? {};
  const type = async (/** @type {string} */ text) => {
    call(field()["onUpdate:modelValue"], text);
    await vue.nextTick();
  };
  const leave = async () => {
    call(field().onBlur);
    await vue.nextTick();
  };
  return { inspector, stored, field, type, leave };
}

void test("a list setting keeps the space and the new line being typed", async () => {
  const { inspector, stored, field, type } = inspect({ type: "array" }, ["a"]);
  await type("a b ");
  assert.equal(field().modelValue, "a b ");
  await type("a b \n");
  assert.equal(field().modelValue, "a b \n");
  assert.deepEqual(stored.at(-1), ["a b"]);
  inspector.close();
});

void test("a list setting shows the value an undo brings back", async () => {
  const { inspector, field, type } = inspect({ type: "array" }, ["a"]);
  const before = inspector.props.node;
  await type("a\nb");
  inspector.props.node = before;
  await vue.nextTick();
  assert.equal(field().modelValue, "a");
  inspector.close();
});

void test("a JSON setting shows the number it stores when a long one is rounded", async () => {
  for (const [typed, shown, warns] of [
    ["12345678901234567891", "12345678901234567000", true],
    ["-9007199254740993", "-9007199254740992", true],
    ["9007199254740991", "9007199254740991", false],
    ["0.12345678901234567", "0.12345678901234567", false],
    ['"12345678901234567891"', '"12345678901234567891"', false],
  ]) {
    const { inspector, field, type, leave } = inspect({ type: "object" }, 1);
    await type(String(typed));
    await leave();
    assert.equal(field().modelValue, shown);
    assert.equal(inspector.text().includes("jsonRounded"), warns, `${typed}`);
    inspector.close();
  }
});

void test("the label of a JSON setting points at its field", () => {
  const { inspector, field } = inspect({ type: "object" }, {});
  assert.equal(field().id, "inspector-setting");
  inspector.close();
});

void test("a backtick without its pair leaves the rest of a description as text", () => {
  assert.deepEqual(codeSpans("Use `id`, not a ` alone"), [
    { code: false, text: "Use " },
    { code: true, text: "id" },
    { code: false, text: ", not a ` alone" },
  ]);
});

void test("the default of a setting is named in the reader's language", () => {
  const table = mountComponent(SchemaTable, {
    schema: {
      type: "object",
      properties: { size: { type: "number", default: 5 } },
    },
  });
  assert.match(
    JSON.stringify(table.all("UTable")[0]?.props),
    /library\.schema\.default/,
  );
  table.close();
});

void test("an icon is known when a set whose name is longer has it", async () => {
  /** @type {Record<string, string[]>} */
  const sets = { mdi: ["home"], "mdi-light": ["alarm"] };
  const before = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const { pathname, searchParams } = new URL(String(url), "http://dms");
    const set = sets[pathname.split("/").at(-1)?.replace(".json", "") ?? ""];
    const name = searchParams.get("icons") ?? "";
    if (!set) return new Response("", { status: 404 });
    return Response.json(set.includes(name) ? {} : { not_found: [name] });
  };
  try {
    assert.equal(await isUnknownIcon("i-mdi-light-alarm"), false);
    assert.equal(await isUnknownIcon("i-mdi-home"), false);
    assert.equal(await isUnknownIcon("i-mdi-light-nothing"), true);
  } finally {
    globalThis.fetch = before;
  }
});
