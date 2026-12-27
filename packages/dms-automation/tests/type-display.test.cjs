const assert = require("node:assert/strict");
const { test } = require("node:test");
const { component } = require("./helpers/frontend.cjs");
const { isPropertyBag, isString } = require("../dist/types/guards.js");

const vue = require("../frontend-vue/node_modules/vue");
const {
  renderToString,
} = require("../frontend-vue/node_modules/vue/server-renderer");

/** @type {Record<string, string>} */
const MESSAGES = {
  "acme.trigger.name": "Déclencheur traduit",
  "acme.trigger.description": "Description traduite",
  "acme.action.name": "Action traduite",
  "acme.data.name": "Donnée traduite",
  "acme.data.description": "Donnée décrite",
  "dms_automation.nodes.kinds.if": "Si",
};
/**
 * @param {string} value
 * @returns {string}
 */
function processI18n(value) {
  if (!value.startsWith("$")) return value;
  const key = value.slice(1);
  return MESSAGES[key] ?? key;
}

globalThis.useTranslation = () => ({ processI18n });
globalThis.useI18n = () => ({
  /** @param {unknown} key */
  t: (key) => key,
  te: () => false,
  locale: { value: "en" },
});
globalThis.useToast = () => ({ add() {} });
globalThis.useRegionalFormat = () => ({
  /** @param {Intl.DateTimeFormatOptions} [options] */
  dateTimeFormat: (options) => new Intl.DateTimeFormat("en", options),
});

const SlotStub = vue.defineComponent({
  inheritAttrs: false,
  setup:
    (_, { slots }) =>
    () =>
      vue.h("div", [slots.header?.(), slots.default?.()]),
});
/** `UButton` as a native button, keeping the attributes the layer gives it. */
const ButtonStub = vue.defineComponent({
  inheritAttrs: false,
  setup:
    (_, { slots, attrs }) =>
    () =>
      vue.h("button", attrs, slots.default?.()),
});
/** `UTable`'s headers, then each row's `<column>-cell` slot or its accessor's value. */
const TableStub = vue.defineComponent({
  props: {
    data: { type: Array, required: true },
    columns: { type: Array, required: true },
  },
  setup:
    (props, { slots }) =>
    () =>
      vue.h("table", [
        vue.h(
          "tr",
          props.columns.map((column) => vue.h("th", column.header)),
        ),
        ...props.data.map((original) =>
          vue.h(
            "tr",
            props.columns.map((column) => {
              const cell = slots[`${column.id ?? column.accessorKey}-cell`];
              return vue.h(
                "td",
                cell
                  ? cell({ row: { original } })
                  : String(original[column.accessorKey] ?? ""),
              );
            }),
          ),
        ),
      ]),
});
const HOST_COMPONENTS = [
  "UTabs",
  "USwitch",
  "USelect",
  "UTextarea",
  "UTooltip",
  "DmsStatusPill",
  "DmsAutomationSchemaTable",
  "DmsAutomationWiredField",
  "DmsAutomationGroupPortEditor",
  "DmsCardPanel",
  "UCard",
  "UBadge",
  "UButton",
  "UAlert",
  "UIcon",
  "UInput",
];

/**
 * @param {unknown} root
 * @param {Record<string, unknown>} props
 * @param {Record<string, import("../frontend-vue/node_modules/vue").Component>} [components]
 */
async function render(root, props, components = {}) {
  const app = vue.createSSRApp({ render: () => vue.h(root, props) });
  /** @param {unknown} key */
  app.config.globalProperties.$t = (key) => key;
  app.config.warnHandler = () => {};
  for (const name of HOST_COMPONENTS) app.component(name, SlotStub);
  app.component("UTable", TableStub);
  for (const [name, definition] of Object.entries(components))
    app.component(name, definition);
  return renderToString(app);
}

const keyedTrigger = {
  id: "acme.keyed",
  name: "$acme.trigger.name",
  description: "$acme.trigger.description",
};
const plainTrigger = {
  id: "acme.plain",
  name: "Plain trigger",
  description: "Plain description",
};

void test("builder palette labels translate keyed trigger, action and data-node types", async () => {
  /**
   * @param {string} name
   * @param {string} category
   * @param {string} typeRegistry
   */
  const kind = (name, category, typeRegistry) => ({
    kind: name,
    meta: {
      continuationPorts: [],
      sidePorts: [],
      ui: { label: name, category, typeRegistry },
    },
  });
  const html = await render(component("Editor/BuilderPalette.vue"), {
    nodeKinds: [
      kind("trigger", "trigger", "triggers"),
      kind("action", "action", "actions"),
      kind("data", "data", "dataNodes"),
    ],
    triggerTypes: [keyedTrigger, plainTrigger],
    actionTypes: [{ id: "acme.action", name: "$acme.action.name" }],
    dataNodeTypes: [
      {
        id: "acme.data",
        category: "acme",
        name: "$acme.data.name",
        description: "",
      },
    ],
  });

  assert.match(html, /Déclencheur traduit/);
  assert.match(html, /Plain trigger/);
  assert.match(html, /Action traduite/);
  assert.match(html, /Donnée traduite/);
  assert.doesNotMatch(html, /acme\.(trigger|action|data)\.name/);
});

void test("builder palette labels translate keyed flow blocks", async () => {
  const html = await render(component("Editor/BuilderPalette.vue"), {
    nodeKinds: [
      {
        kind: "if",
        meta: {
          continuationPorts: [],
          sidePorts: [],
          ui: { label: "$dms_automation.nodes.kinds.if", category: "flow" },
        },
      },
    ],
    triggerTypes: [],
    actionTypes: [],
    dataNodeTypes: [],
  });

  assert.match(html, />Si</);
  assert.doesNotMatch(html, /nodes\.kinds\.if/);
});

void test("builder palette wraps a long block name and names it in full on hover, where truncating it hid its end", async () => {
  const name = "Mark translations reviewed in every language";
  const html = await render(
    component("Editor/BuilderPalette.vue"),
    {
      nodeKinds: [
        {
          kind: "action",
          meta: {
            continuationPorts: [],
            sidePorts: [],
            ui: {
              label: "action",
              category: "action",
              typeRegistry: "actions",
            },
          },
        },
      ],
      triggerTypes: [],
      actionTypes: [{ id: "acme.review", name }],
      dataNodeTypes: [],
    },
    { UButton: ButtonStub },
  );

  assert.match(html, new RegExp(`title="${name}"`));
  assert.match(
    html,
    new RegExp(`<span class="line-clamp-2[^"]*">${name}</span>`),
  );
  assert.doesNotMatch(html, new RegExp(`class="[^"]*truncate[^"]*">${name}<`));
});

void test("every built-in node kind is named by a key both locales translate", () => {
  const { nodeKinds } = require("../dist/runtime/nodeKinds.js");
  require("../dist/runtime/builtins");
  const locales = [
    require("../frontend-vue/i18n/locales/dms-automation-en-GB.json"),
    require("../frontend-vue/i18n/locales/dms-automation-fr-FR.json"),
  ];
  /**
   * @param {unknown} messages
   * @param {string} key
   * @returns {unknown}
   */
  const lookup = (messages, key) =>
    key
      .split(".")
      .reduce((o, part) => (isPropertyBag(o) ? o[part] : undefined), messages);
  for (const { kind, meta } of nodeKinds.listAll()) {
    const label = meta.ui?.label;
    if (label === undefined) continue;
    assert.match(label, /^\$dms_automation\./, `kind "${kind}"`);
    for (const messages of locales) {
      const message = lookup(messages, label.slice(1));
      assert.ok(isString(message), label);
      assert.match(message, /\S/, label);
    }
  }
});

void test("node inspector shows the translated type of the selected node", async () => {
  const NodeInspector = component("Editor/NodeInspector.vue");
  const props = {
    dataEdges: [],
    actionType: null,
    triggerTypes: [keyedTrigger, plainTrigger],
    actionTypes: [],
    dataNodeTypes: [],
    nodeKinds: [],
  };
  /** @param {string} typeId */
  const node = (typeId) => ({ id: "n1", kind: "trigger", typeId, config: {} });

  const keyed = await render(NodeInspector, {
    ...props,
    node: node(keyedTrigger.id),
    triggerType: keyedTrigger,
  });
  assert.match(keyed, /Déclencheur traduit/);
  assert.doesNotMatch(keyed, /acme\.trigger\.name/);

  const plain = await render(NodeInspector, {
    ...props,
    node: node(plainTrigger.id),
    triggerType: plainTrigger,
  });
  assert.match(plain, /Plain trigger/);
});

void test("describe helpers translate keyed step names and show the server's schedule text", () => {
  const {
    stepTitle,
    summarizeNode,
  } = require("../frontend-vue/app/utils/describe.ts");
  /**
   * @param {string} key
   * @param {Record<string, unknown>} [params]
   * @returns {string}
   */
  const t = (key, params = {}) =>
    key.startsWith("$")
      ? `${key.slice(1)}${Object.keys(params).length ? JSON.stringify(params) : ""}`
      : key;

  assert.equal(
    summarizeNode(
      "trigger",
      "cron",
      { cron: "0 2 * * *" },
      t,
      "Every day at 02:00 (UTC)",
    ),
    "Every day at 02:00 (UTC)",
  );
  assert.equal(
    summarizeNode("trigger", "cron", { cron: "0 2 * * *" }, t),
    "0 2 * * *",
  );
  assert.equal(
    summarizeNode("trigger", "webhook", { path: "/hooks/a", method: "PUT" }, t),
    "PUT /hooks/a",
  );
  assert.equal(
    stepTitle({ nodeId: "n", typeName: "$acme.action.name" }, processI18n),
    "Action traduite",
  );
  assert.equal(
    stepTitle({ nodeId: "n", label: "Push", typeName: "x" }, processI18n),
    "Push",
  );
  assert.equal(
    summarizeNode(
      "action",
      "http.request",
      { url: "https://erp.acme.io/api/invoices", method: "POST" },
      t,
    ),
    "POST erp.acme.io/api/invoices",
  );
});

void test("schema tables show item types, nested fields, one-of rules and inline code", async () => {
  const html = await render(component("Catalog/SchemaTable.vue"), {
    schema: {
      type: "object",
      properties: {
        userIds: { type: "array", items: { type: "string" } },
        roleIds: { type: "array", items: { type: "string" } },
        options: {
          type: "object",
          properties: { retries: { type: "number" } },
        },
        cron: { type: "string", description: "e.g. `*/5 * * * *`" },
      },
      anyOf: [{ required: ["userIds"] }, { required: ["roleIds"] }],
    },
  });
  assert.match(html, /string\[\]/);
  assert.match(html, /options\.retries/);
  assert.match(html, /<code[^>]*>\*\/5 \* \* \* \*<\/code>/);
  assert.match(html, /dms_automation\.library\.schemaOneOf/);
});

void test("schema tables drop the description column when no field has one", async () => {
  const html = await render(component("Catalog/SchemaTable.vue"), {
    schema: { properties: { ok: { type: "boolean" } } },
  });
  assert.doesNotMatch(html, /library\.schema\.description/);
});

void test("a webhook endpoint offers no URL to copy until the server's address is known", async () => {
  globalThis.useApiData = () => ({
    data: vue.ref(null),
    error: vue.ref(null),
    status: vue.ref("pending"),
  });
  const CopyButton = vue.defineComponent({
    props: { value: String },
    setup: (props) => () => vue.h("button", { "data-copy": props.value }),
  });
  const compact = await render(
    component("WebhookEndpoint.vue"),
    { path: "/webhooks/orders", compact: true },
    { DmsCopyButton: CopyButton },
  );
  assert.match(compact, /POST \/webhooks\/orders/);
  assert.doesNotMatch(compact, /data-copy/);
  const full = await render(
    component("WebhookEndpoint.vue"),
    { path: "/webhooks/orders" },
    {
      DmsCopyButton: CopyButton,
      USkeleton: vue.defineComponent({
        setup: () => () => vue.h("i", "loading"),
      }),
    },
  );
  assert.match(full, /loading/);
  assert.doesNotMatch(full, /data-copy|curl/);
});

void test("dates are written through the page's regional format", () => {
  const {
    describeDateTime,
    describeTime,
  } = require("../frontend-vue/app/utils/describe.ts");
  /** @param {Intl.DateTimeFormatOptions} options */
  const regional = (options) =>
    new Intl.DateTimeFormat("en-GB", {
      ...options,
      timeZone: options.timeZone ?? "America/New_York",
      hourCycle: "h12",
    });
  const date = new Date(Date.UTC(2020, 9, 12, 17, 57));
  assert.equal(describeDateTime(date, regional), "12 Oct 2020, 1:57 pm");
  assert.equal(
    describeDateTime(date, regional, "Europe/Paris"),
    "12 Oct 2020, 7:57 pm",
  );
  assert.equal(describeTime("not a date", regional), "—");
  assert.equal(describeDateTime(null, regional), "—");
});

void test("a step's inputs named type and value read key by key", () => {
  const { unwrapDescribed } = require("../frontend-vue/app/utils/describe.ts");
  const inputs = {
    key: { type: "string", value: "theme" },
    type: { type: "string", value: "color" },
    value: { type: "string", value: "#fff" },
  };
  assert.deepEqual(unwrapDescribed(inputs), {
    key: "theme",
    type: "color",
    value: "#fff",
  });
  assert.deepEqual(
    unwrapDescribed({ type: "object", value: { type: "x", value: 1 } }),
    { type: "x", value: 1 },
  );
});

void test("durations and times ago round before they pick their unit", () => {
  const {
    describeDuration,
    describeRelative,
  } = require("../frontend-vue/app/utils/describe.ts");
  assert.deepEqual(
    [640, 999.6, 2400, 59_949, 59_950, 119_500, 184_000].map((ms) =>
      describeDuration(ms, "en"),
    ),
    ["640 ms", "1 s", "2.4 s", "59.9 s", "1 min 0 s", "2 min 0 s", "3 min 4 s"],
  );
  /** @param {number} ms */
  const ago = (ms) => describeRelative(new Date(Date.now() - ms), "en");
  assert.deepEqual([59_700, 3_580_000, 43_200_000, 85_500_000].map(ago), [
    "1 min. ago",
    "1 hr. ago",
    "12 hr. ago",
    "yesterday",
  ]);
});

void test("node inspector shows a number input's schema default while the step leaves it unset", async () => {
  /** @type {import("../frontend-vue/node_modules/vue").Component} */
  const NumberStub = vue.defineComponent({
    props: { modelValue: { type: Number, default: undefined } },
    setup: (props) => () =>
      vue.h("input", { "data-number": "", value: props.modelValue }),
  });
  const listMembers = {
    id: "acme.list-members",
    name: "List members",
    inputSchema: {
      type: "object",
      properties: {
        pageSize: { type: "integer", default: 50 },
        offset: { type: "number", default: 0.5 },
      },
    },
  };
  /** @param {Record<string, unknown>} config */
  const inspect = (config) =>
    render(
      component("Editor/NodeInspector.vue"),
      {
        node: { id: "n1", kind: "action", typeId: listMembers.id, config },
        dataEdges: [],
        triggerType: null,
        actionType: listMembers,
        triggerTypes: [],
        actionTypes: [listMembers],
        dataNodeTypes: [],
        nodeKinds: [],
      },
      { DmsInputNumber: NumberStub, DmsFieldRow: SlotStub },
    );

  const unset = await inspect({});
  assert.match(unset, /<input data-number value="50" id="inspector-pageSize"/);
  assert.match(unset, /<input data-number value="0.5" id="inspector-offset"/);

  const set = await inspect({ pageSize: 10 });
  assert.match(set, /<input data-number value="10" id="inspector-pageSize"/);
});
