const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderGenericNode, stubVueFlow } = require("./helpers/frontend.cjs");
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

stubVueFlow();
globalThis.useTranslation = () => ({
  processI18n: (/** @type {string} */ v) => v,
});
globalThis.useI18n = () => text;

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
  const html = await renderGenericNode({
    label: "Media",
    category: "media",
    module: "dms-media",
  });
  assert.match(html, />Médias</);
  assert.doesNotMatch(html, />media</);
});
