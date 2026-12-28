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

void test("Compare orders two decimals written as text by their exact value, whatever their size", () => {
  const ascending = [
    "-1e500",
    "-9e400",
    "-1e400",
    "-1e-400",
    "0",
    "1e-500",
    "1e-400",
    ".1",
    "0.10000000000000000000001",
    "9",
    "10",
    "1e400",
    "9e400",
    "1e500",
  ];
  for (const [i, a] of ascending.entries()) {
    for (const [j, b] of ascending.entries()) {
      const pair = `${a} and ${b}`;
      assert.equal(resultOf("compare.lt", { a, b }), i < j, pair);
      assert.equal(resultOf("compare.eq", { a, b }), i === j, pair);
    }
  }
  for (const [a, b] of [
    ["1e400", "10.0E+399"],
    ["-0", "0e9"],
    ["1.50", "01.5"],
    ["100", "1e2"],
    ["0.001", "1e-3"],
  ]) {
    assert.equal(resultOf("compare.eq", { a, b }), true, `${a} and ${b}`);
  }
});

void test("Math reads a text as Compare does: a decimal, not a hexadecimal number", () => {
  assert.equal(resultOf("math.add", { a: " 1.5e1 ", b: true }), 16);
  for (const a of ["0x10", "0b1", "Infinity", "", "1,5"]) {
    assert.throws(() => resultOf("math.add", { a, b: 1 }), {
      message: `math.add: a is not a number (${JSON.stringify(a)})`,
    });
  }
});

void test("Extract fails on a start or an end that is not a number, and reads a missing one as before", () => {
  const extract = (/** @type {object} */ range) =>
    resultOf("string.substring", { s: "hello", ...range });
  assert.throws(() => extract({ start: "abc", end: 3 }), {
    message: 'string.substring: start is not a number ("abc")',
  });
  assert.throws(() => extract({ start: 1, end: "abc" }), {
    message: 'string.substring: end is not a number ("abc")',
  });
  assert.equal(extract({ start: "1", end: "3" }), "el");
  assert.equal(extract({ start: null, end: null }), "hello");
  assert.equal(extract({ end: 2 }), "he");
  assert.equal(extract({ start: -5, end: 99 }), "hello");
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
