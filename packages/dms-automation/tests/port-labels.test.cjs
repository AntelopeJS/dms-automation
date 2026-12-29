const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderGenericNode, stubVueFlow } = require("./helpers/frontend.cjs");
const { portLabel } = require("../frontend-vue/app/utils/describe.ts");

/** @type {Record<string, string>} */
const MESSAGES = {
  "acme.fields.userId": "Utilisateur",
  "acme.fields.tenantId": "Organisation",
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

stubVueFlow();
globalThis.useTranslation = () => ({ processI18n });
globalThis.useI18n = () => ({
  /** @param {unknown} key */
  t: (key) => key,
  te: () => false,
});

void test("portLabel prefers the field's title and falls back to its key", () => {
  assert.equal(
    portLabel({ name: "userId", title: "$acme.fields.userId" }, processI18n),
    "Utilisateur",
  );
  assert.equal(
    portLabel({ name: "amount", title: "Amount due" }, processI18n),
    "Amount due",
  );
  assert.equal(portLabel({ name: "userId" }, processI18n), "userId");
  assert.equal(
    portLabel({ name: "userId", title: "  " }, processI18n),
    "userId",
  );
});

void test("node ports read as translated titles and keep wiring by key", async () => {
  const html = await renderGenericNode({
    label: "Member joined",
    dataIns: [{ name: "userId", title: "$acme.fields.userId" }],
    dataOuts: [
      { name: "tenantId", title: "$acme.fields.tenantId" },
      { name: "count", type: "number" },
    ],
  });

  assert.match(html, /<span title="userId">Utilisateur<\/span>/);
  assert.match(html, /<span title="tenantId">Organisation<\/span>/);
  assert.match(html, /<span>count<\/span>/);
  assert.doesNotMatch(html, /acme\.fields/);
  assert.match(html, /data-handleid="data-in-userId"/);
  assert.match(html, /data-handleid="data-out-tenantId"/);
  assert.match(html, /data-handleid="data-out-count"/);
});
