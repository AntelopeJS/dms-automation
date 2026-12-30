const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { mockLoads } = require("./helpers/module-load.cjs");

/** @type {unknown[]} */
let redisInstances = [];
/** @type {unknown[][]} */
const warnings = [];

mockLoads({
  "@antelopejs/interface-core": {
    GetInterfaceInstances: (/** @type {string} */ id) =>
      id === "@antelopejs/interface-redis" ? redisInstances : [],
  },
  "@antelopejs/interface-core/logging": {
    Logging: {
      Warn: (/** @type {unknown[]} */ ...args) => warnings.push(args),
    },
  },
});

const { resolveClusterMode } = require("../dist/cluster/mode.js");

beforeEach(() => {
  redisInstances = [];
  warnings.length = 0;
});

void test("resolveClusterMode honors memory regardless of redis availability", () => {
  redisInstances = [{ id: "redis-1" }];
  assert.equal(resolveClusterMode("memory"), "memory");
  assert.deepEqual(warnings, []);
});

void test("resolveClusterMode picks redis when provided and memory otherwise in auto mode", () => {
  assert.equal(resolveClusterMode(), "memory");
  assert.equal(resolveClusterMode("auto"), "memory");
  redisInstances = [{ id: "redis-1" }];
  assert.equal(resolveClusterMode(), "redis");
  assert.equal(resolveClusterMode("auto"), "redis");
  assert.deepEqual(warnings, []);
});

void test("resolveClusterMode uses redis when forced and warns before falling back when absent", () => {
  assert.equal(resolveClusterMode("redis"), "memory");
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0]?.[0]), /cluster\.driver=redis/);

  warnings.length = 0;
  redisInstances = [{ id: "redis-1" }];
  assert.equal(resolveClusterMode("redis"), "redis");
  assert.deepEqual(warnings, []);
});
