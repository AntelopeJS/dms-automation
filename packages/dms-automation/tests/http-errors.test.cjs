const assert = require("node:assert/strict");
const { test } = require("node:test");
const { httpAction } = require("../dist/runtime/builtins/actions/http.js");

const context = {
  procedureId: "p",
  runId: "r",
  log: () => undefined,
  signal: new AbortController().signal,
};

/**
 * What the action fails with.
 * @param {Parameters<typeof httpAction.execute>[0]} input
 * @returns {Promise<string>}
 */
async function failureOf(input) {
  try {
    await httpAction.execute(input, context);
  } catch (err) {
    assert.ok(err instanceof Error);
    return err.message;
  }
  return assert.fail("the request succeeded");
}

void test("a header value that cannot be sent is named, not quoted", async () => {
  const message = await failureOf({
    url: "http://127.0.0.1:9/",
    headers: { Accept: "text/plain", Authorization: "Bearer made-up\nvalue" },
  });
  assert.match(message, /^Invalid header: .*"Authorization"/);
  assert.doesNotMatch(message, /made-up/);
});

void test("a header name that cannot be sent is quoted", async () => {
  assert.match(
    await failureOf({
      url: "http://127.0.0.1:9/",
      headers: { "bad name": "x" },
    }),
    /^Invalid header: .*"bad name"/,
  );
});

void test("a URL holding a password fails without repeating it", async () => {
  for (const url of [
    "http://bob:made-up@127.0.0.1:9/",
    "http://bob:made-up@127.0.0.1:99999/",
  ]) {
    assert.doesNotMatch(await failureOf({ url }), /made-up/, url);
  }
  assert.match(
    await failureOf({ url: "http://bob:made-up@127.0.0.1:9/" }),
    /Authorization header/,
  );
});
