const assert = require("node:assert/strict");
const { test } = require("node:test");
const { isPropertyBag, isString } = require("../dist/types/guards.js");

/**
 * The message a locale holds under a dotted key.
 * @param {unknown} messages
 * @param {string} key
 */
function messageAt(messages, key) {
  let found = messages;
  for (const part of key.split(".")) {
    assert.ok(isPropertyBag(found), key);
    found = found[part];
  }
  assert.ok(isString(found), key);
  return found;
}

void test("a count of one reads in the singular in both languages", () => {
  for (const locale of ["en-GB", "fr-FR"]) {
    /** @type {unknown} */
    const messages = require(
      `../frontend-vue/i18n/locales/dms-automation-${locale}.json`,
    );
    for (const key of [
      "nodes.attempts",
      "trace.logComplete",
      "trace.logTruncated",
      "trace.truncatedTitle",
    ]) {
      const forms = messageAt(messages, `dms_automation.${key}`).split(" | ");
      assert.equal(forms.length, 2, `${locale} ${key}`);
      assert.notEqual(forms[0], forms[1]);
    }
  }
});
