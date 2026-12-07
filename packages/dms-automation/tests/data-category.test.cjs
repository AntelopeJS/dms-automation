const assert = require("node:assert/strict");
const Module = require("node:module");
const { load } = require("./helpers/module-load.cjs");
const { test } = require("node:test");
const { component } = require("./helpers/frontend.cjs");

const vue = require("../frontend-vue/node_modules/vue");
const {
  renderToString,
} = require("../frontend-vue/node_modules/vue/server-renderer");
const {
  dataCategoryLabel,
} = require("../frontend-vue/app/utils/dataCategory.ts");

/** @type {Record<string, string>} */
const MESSAGES = {
  "dms_automation.types.dataCategories.math": "Maths",
  "dms_media.automation.dataCategories.media": "Médias",
  "acme.cats.api": "Interface API",
};
const text = {
  /** @param {string} key */
  t: (key) => MESSAGES[key] ?? key,
  /** @param {string} key */
  te: (key) => Object.hasOwn(MESSAGES, key),
};

const Handle = vue.defineComponent({
  props: { id: String },
  setup: () => () => vue.h("i"),
});
/**
 * @param {string} request
 * @param {...unknown} rest
 * @returns {unknown}
 */
Module._load = function (request, ...rest) {
  if (request === "@vue-flow/core")
    return { Handle, Position: { Left: "left", Right: "right" } };
  /** @type {unknown} */
  const loaded = load.call(this, request, ...rest);
  return loaded;
};
globalThis.useTranslation = () => ({
  processI18n: (/** @type {string} */ v) => v,
});
globalThis.useI18n = () => text;

/** @param {unknown} data */
async function renderNode(data) {
  const app = vue.createSSRApp({
    render: () =>
      vue.h(component("Editor/nodes/GenericNode.vue"), { id: "n1", data }),
  });
  app.config.warnHandler = () => {};
  app.component("UIcon", vue.defineComponent({ setup: () => () => null }));
  return renderToString(app);
}

void test("a category prefers the $-key the module gives", () => {
  assert.equal(
    dataCategoryLabel("$acme.cats.api", text, "acme"),
    "Interface API",
  );
  assert.equal(
    dataCategoryLabel("$acme.cats.missing", text, "acme"),
    "Missing",
  );
});

void test("a category falls back to its own, then its module's, then words", () => {
  assert.equal(dataCategoryLabel("math", text), "Maths");
  assert.equal(dataCategoryLabel("media", text, "dms-media"), "Médias");
  assert.equal(
    dataCategoryLabel("media", text, "@antelopejs/dms-media"),
    "Médias",
  );
  assert.equal(dataCategoryLabel("media", text, "dms-other"), "Media");
  assert.equal(dataCategoryLabel("media", text), "Media");
  assert.equal(
    dataCategoryLabel("file-storage", text, "dms-media"),
    "File storage",
  );
  assert.equal(dataCategoryLabel("fileStorage", text), "File storage");
});

void test("a data node shows its module's category label as a badge", async () => {
  const html = await renderNode({
    label: "Media",
    category: "media",
    module: "dms-media",
  });
  assert.match(html, />Médias</);
  assert.doesNotMatch(html, />media</);
  assert.match(
    await renderNode({ label: "Api", category: "api", module: "dms-api" }),
    />Api</,
  );
});
