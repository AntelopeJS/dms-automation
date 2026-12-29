const Module = require("node:module");
const { mock } = require("node:test");

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown}
 */
function isCallable(value) {
  return value instanceof Function;
}

/** @type {unknown} */
const load = Module._load;
if (!isCallable(load))
  throw new Error("Module._load is not available in this Node");

/**
 * Intercept `require()` for every key in `mocks` and delegate all others to
 * Node's real loader.
 * @param {Record<string, unknown>} mocks
 */
function mockLoads(mocks) {
  mock.method(
    Module,
    "_load",
    (
      /** @type {string} */ name,
      /** @type {unknown} */ parent,
      /** @type {boolean} */ isMain,
    ) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      /** @type {unknown} */
      const loaded = load.call(Module, name, parent, isMain);
      return loaded;
    },
  );
}

module.exports = { isCallable, load, mockLoads };
