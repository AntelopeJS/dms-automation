const assert = require("node:assert/strict");
const path = require("node:path");
const { afterEach, test } = require("node:test");
const { FRONTEND } = require("./helpers/frontend.cjs");
const { isPropertyBag } = require("../dist/types/guards.js");

/** @type {unknown} */
const picker = require(path.join(FRONTEND, "app/components/IconPicker.vue"));

/**
 * @param {unknown} value
 * @returns {value is (icon: string) => Promise<unknown>} Whether the value can be called.
 */
function isLookup(value) {
  return value instanceof Function;
}

/** @param {string} icon */
function isUnknownIcon(icon) {
  const lookup = isPropertyBag(picker) ? picker.isUnknownIcon : undefined;
  assert.ok(isLookup(lookup));
  return lookup(icon);
}

const { fetch } = globalThis;
afterEach(() => {
  globalThis.fetch = fetch;
});

/**
 * A server with these icon sets, answering as the dashboard's does.
 * @param {Record<string, string[]>} sets
 */
function serve(sets) {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    const set = path.basename(url.pathname, ".json");
    if (!Object.hasOwn(sets, set)) {
      return Response.json({ message: "Unknown" }, { status: 404 });
    }
    const asked = (url.searchParams.get("icons") ?? "").split(",");
    return Response.json({
      not_found: asked.filter((icon) => !sets[set].includes(icon)),
    });
  };
}

void test("an icon is unknown when its set lacks it, or when no set has its name", async () => {
  serve({ ph: ["bell"] });
  assert.equal(await isUnknownIcon("i-ph-bell"), false);
  assert.equal(await isUnknownIcon("i-ph-nope"), true);
  assert.equal(await isUnknownIcon("i-mdi-home"), true);
});

void test("a set whose name holds a hyphen is found", async () => {
  serve({ "material-symbols": ["home-work"] });
  assert.equal(await isUnknownIcon("i-material-symbols-home-work"), false);
  assert.equal(await isUnknownIcon("i-material-symbols-nope"), true);
});

void test("a server that cannot answer says nothing of the icon", async () => {
  globalThis.fetch = async () => new Response("", { status: 503 });
  assert.equal(await isUnknownIcon("i-ph-bell"), false);
  globalThis.fetch = () => Promise.reject(new TypeError("fetch failed"));
  assert.equal(await isUnknownIcon("i-ph-bell"), false);
});
