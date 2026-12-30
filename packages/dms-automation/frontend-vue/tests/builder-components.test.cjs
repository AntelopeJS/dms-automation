const assert = require("node:assert/strict");
const { test } = require("node:test");
const { isCallable } = require("../../tests/helpers/module-load.cjs");
const { vue, mountComponent } = require("./helpers/builder.cjs");
const GroupPortEditor =
  require("../app/components/Editor/GroupPortEditor.vue").default;
const NodeInspector =
  require("../app/components/Editor/NodeInspector.vue").default;
const GroupNode =
  require("../app/components/Editor/nodes/GroupNode.vue").default;
const ProcedureSwitcher =
  require("../app/components/Editor/ProcedureSwitcher.vue").default;
const JsonField = require("../app/components/Editor/JsonField.vue").default;
const EditorBanners =
  require("../app/build/components/editor/EditorBanners.vue").default;

Object.assign(globalThis, {
  useI18n: () => ({ t: String, te: () => false }),
  useTranslation: () => ({ processI18n: String }),
  useRegionalFormat: () => ({ dateTimeFormat: () => ({ format: String }) }),
});

/** Calls a listener the element has, as the browser would; none does nothing. @param {unknown} handler @param {...unknown} args */
function call(handler, ...args) {
  if (isCallable(handler)) handler(...args);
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

void test("typing through another port's name renames one port without losing the other", async () => {
  const { editor, emitted, nameInput } = portEditor();
  call(nameInput()["onUpdate:modelValue"], "input1");
  await vue.nextTick();
  assert.equal(emitted.length, 0);
  call(nameInput()["onUpdate:modelValue"], "input");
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
  assert.deepEqual(emitted, []);
  assert.equal(nameInput().modelValue, "input1");
  assert.match(
    String(editor.all("UAlert")[0]?.props.title),
    /groupPorts\.duplicate.*input1/,
  );
  editor.close();
});

void test("a setting choosing among numbers stores the number picked", () => {
  /** @type {{ config: Record<string, unknown> }[]} */
  const updates = [];
  const inspector = mountComponent(NodeInspector, {
    node: {
      id: "e",
      kind: "action",
      typeId: "t.enum",
      config: { size: 1 },
      position: { x: 0, y: 0 },
    },
    dataEdges: [],
    triggerType: null,
    actionType: {
      id: "t.enum",
      name: "Sized",
      inputSchema: {
        type: "object",
        properties: { size: { type: "number", enum: [1, 2, 3] } },
      },
    },
    dataNodeTypes: [],
    nodeKinds: [],
    "onUpdate:node": (/** @type {{ config: Record<string, unknown> }} */ n) =>
      updates.push(n),
  });
  const select = inspector.all("DmsInputSelect")[0]?.props ?? {};
  assert.equal(select.modelValue, "1");
  call(select["onUpdate:modelValue"], "2");
  assert.deepEqual(
    updates.map((n) => n.config),
    [{ size: 2 }],
  );
  inspector.close();
});

void test("a group shows its problem and the outcome of its last run", () => {
  const group = mountComponent(GroupNode, {
    id: "g",
    data: {
      label: "Billing",
      ports: [],
      run: { status: "failed", durationMs: 5 },
      issue: { severity: "error", message: "must declare a trigger input" },
    },
  });
  const outline = String(group.root.children[0]?.props.class);
  assert.match(outline, /border-error/);
  assert.match(group.text(), /must declare a trigger input/);
  assert.ok(group.all("UIcon").some((icon) => icon.props.name === "i-ph-x"));
  group.close();
});

void test("a JSON setting keeps text that reads as JSON as text", async () => {
  for (const [value, shown] of [
    ["123", '"123"'],
    ["true", '"true"'],
    ["hello", "hello"],
  ]) {
    /** @type {unknown[]} */
    const emitted = [];
    const field = mountComponent(JsonField, {
      modelValue: value,
      "onUpdate:modelValue": (/** @type {unknown} */ v) => emitted.push(v),
    });
    const box = () => field.all("DmsInputTextarea")[0]?.props ?? {};
    assert.equal(box().modelValue, shown);
    call(box().onBlur);
    assert.deepEqual(emitted, []);
    call(box()["onUpdate:modelValue"], "45");
    await vue.nextTick();
    call(box().onBlur);
    assert.deepEqual(emitted, [45]);
    field.close();
  }
});

void test("the switcher says no procedure matches once they are read, not while they load", async () => {
  const switcher = mountComponent(ProcedureSwitcher, {
    open: true,
    procedures: [],
    loading: true,
    currentId: null,
    proceduresUrl: "/p",
  });
  assert.doesNotMatch(switcher.text(), /switcher\.none|"count":0/);
  switcher.props.loading = false;
  await vue.nextTick();
  assert.match(switcher.text(), /switcher\.none/);
  switcher.close();
});

void test("editor banners show active notices and stay empty when none apply", async () => {
  const base = {
    loadError: null,
    templateNotFound: false,
    editorMode: "procedure",
    libraryBackUrl: "/modules/automation/library?tab=templates",
    saveBlocked: false,
    blockingIssues: [],
    pausedBanner: null,
    saving: false,
    testing: false,
    overlayRun: null,
    overlayIsTest: false,
    overlayLook: { tone: "success", icon: "i-ph-check" },
    overlaySummary: "",
    overlayDescription: "",
    isDirty: false,
  };
  const banners = mountComponent(EditorBanners, base);
  assert.equal(banners.all("DmsNoticeBanner").length, 0);
  banners.props.pausedBanner = {
    title: "Paused",
    description: "Not firing",
  };
  await vue.nextTick();
  assert.equal(banners.all("DmsNoticeBanner").length, 1);
  assert.equal(banners.all("DmsNoticeBanner")[0]?.props.title, "Paused");
  banners.close();
});
