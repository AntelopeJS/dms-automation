const assert = require("node:assert/strict");
const { test } = require("node:test");
const { vue, mountComponent } = require("./helpers/builder.cjs");
const GroupPortEditor =
  require("../app/components/Editor/GroupPortEditor.vue").default;

Object.assign(globalThis, {
  useI18n: () => ({ t: String }),
});

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown} Whether the value is a listener.
 */
function isListener(value) {
  return value instanceof Function;
}

/** Calls a listener the element has, as the browser would; none does nothing. @param {unknown} handler @param {...unknown} args */
function call(handler, ...args) {
  if (isListener(handler)) handler(...args);
}

/** @param {string} name */
const dataIn = (name) => ({ name, kind: "data", direction: "in" });

/** The port editor over two data inputs, and what it emits. */
function portEditor() {
  /** @type {{ name: string }[][]} */
  const emitted = [];
  const editor = mountComponent(GroupPortEditor, {
    ports: [dataIn("input1"), dataIn("input10")],
    "onPorts:update": (/** @type {{ name: string }[]} */ next) => {
      emitted.push(next);
      editor.props.ports = next;
    },
  });
  const nameInput = () => editor.all("UInput")[1]?.props ?? {};
  return { editor, emitted, nameInput };
}

void test("a port name is kept when its field is left, not at each key", async () => {
  const { editor, emitted, nameInput } = portEditor();
  call(nameInput()["onUpdate:modelValue"], "input1");
  await vue.nextTick();
  call(nameInput()["onUpdate:modelValue"], "input");
  await vue.nextTick();
  call(nameInput().onBlur);
  await vue.nextTick();
  assert.deepEqual(
    emitted.map((ports) => ports.map((p) => p.name)),
    [["input1", "input"]],
  );
  editor.close();
});

void test("a port name another port of its list has is refused and named", async () => {
  const { editor, emitted, nameInput } = portEditor();
  call(nameInput()["onUpdate:modelValue"], "input1");
  await vue.nextTick();
  call(nameInput().onBlur);
  await vue.nextTick();
  assert.deepEqual(emitted, []);
  assert.equal(nameInput().modelValue, "input1");
  assert.match(
    String(editor.all("UAlert")[0]?.props.title),
    /groupPorts\.duplicate.*input1/,
  );
  editor.close();
});
