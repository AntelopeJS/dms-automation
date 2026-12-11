const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { test } = require("node:test");

const HIDE_REDIS = `
const Module = require("node:module");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@antelopejs/interface-redis")) {
    const error = new Error("Cannot find module '" + request + "'");
    error.code = "MODULE_NOT_FOUND";
    throw error;
  }
  return resolve.call(this, request, ...rest);
};
`;

/**
 * Loads a built file in a process where `@antelopejs/interface-redis` does not resolve.
 * @param {string} file
 */
function loadWithoutRedis(file) {
  execFileSync(
    process.execPath,
    [
      "-e",
      `${HIDE_REDIS}require(${JSON.stringify(path.resolve(__dirname, file))});`,
    ],
    { stdio: "pipe" },
  );
}

void test("the module entry loads when an install skipped the optional interface-redis", () => {
  assert.doesNotThrow(() => loadWithoutRedis("../dist/index.js"));
});

void test("the cluster files load without interface-redis, since they import it only when started", () => {
  assert.doesNotThrow(() => loadWithoutRedis("../dist/cluster/bus.js"));
  assert.doesNotThrow(() => loadWithoutRedis("../dist/cluster/leader.js"));
});
