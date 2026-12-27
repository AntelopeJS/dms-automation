const assert = require("node:assert/strict");
const { test } = require("node:test");
const { builtinDataNodes } = require("../dist/runtime/builtins");
const { isPropertyBag } = require("../dist/types/guards.js");

const nodes = new Map(builtinDataNodes.map((node) => [node.id, node]));

/**
 * @param {string} id
 * @param {Record<string, unknown>} inputs
 * @returns {unknown}
 */
function resultOf(id, inputs) {
  const output = nodes.get(id)?.evaluate(inputs);
  assert.ok(isPropertyBag(output));
  return output.result;
}

void test("Set a field keeps a list a list, whether the field is in it or below it", () => {
  const items = [{ name: "a" }, { name: "b" }];
  assert.deepEqual(
    resultOf("object.set", {
      obj: { items },
      path: "items.0.name",
      value: "z",
    }),
    { items: [{ name: "z" }, { name: "b" }] },
  );
  assert.deepEqual(
    resultOf("object.set", { obj: items, path: "2", value: "end" }),
    [...items, "end"],
  );
  assert.deepEqual(items, [{ name: "a" }, { name: "b" }]);
});

void test("Set a field a list cannot hold still keeps the field", () => {
  for (const path of ["name", "4000000000", "01"]) {
    assert.deepEqual(
      resultOf("object.set", { obj: ["a"], path, value: 1 }),
      { 0: "a", [path]: 1 },
      path,
    );
  }
});

void test("Compare tells apart two long ids written as text", () => {
  const [low, high] = ["1234567890123456788", "1234567890123456789"];
  for (const mode of ["auto", "number"]) {
    assert.equal(resultOf("compare.eq", { a: low, b: high, mode }), false);
    assert.equal(resultOf("compare.lt", { a: low, b: high, mode }), true);
    assert.equal(
      resultOf("compare.gt", { a: `-${low}`, b: `-${high}`, mode }),
      true,
    );
    assert.equal(
      resultOf("compare.eq", { a: ` +0${low} `, b: low, mode }),
      true,
    );
  }
});

void test("an empty separator or search text goes between characters, never inside an emoji", () => {
  assert.deepEqual(resultOf("string.split", { s: "👋🏽é", separator: "" }), [
    "👋🏽",
    "é",
  ]);
  assert.equal(
    resultOf("string.replace", { s: "a👋b", search: "", replacement: "-" }),
    "a-👋-b",
  );
});
