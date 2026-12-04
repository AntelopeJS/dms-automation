const assert = require("node:assert/strict");
const { test } = require("node:test");
const { component } = require("../../tests/helpers/frontend.cjs");
const vue = require("vue");

/**
 * @typedef {object} Box
 * @property {Record<string, unknown>} props What the renderer patched onto the element.
 * @property {Box[]} children The elements inside it, in order.
 * @property {Box | null} parent The element it sits in.
 * @property {string} [text] The text of a text node.
 * @property {() => { left: number; right: number; width: number; height: number }} getBoundingClientRect Where the element is on screen.
 */

/** The width the covering inspector takes of the canvas's right edge. */
const COVER = 400;
const CANVAS = { width: 1200, height: 800 };

/** @returns {Box} An empty element sized as the canvas. */
function box() {
  return {
    props: {},
    children: [],
    parent: null,
    getBoundingClientRect: () => ({
      left: 0,
      right: CANVAS.width,
      width: CANVAS.width,
      height: CANVAS.height,
    }),
  };
}

/** @param {Box} child @param {Box} parent @param {Box | null} [anchor] */
function insert(child, parent, anchor = null) {
  child.parent = parent;
  const at = anchor ? parent.children.indexOf(anchor) : -1;
  parent.children.splice(at < 0 ? parent.children.length : at, 0, child);
}

/** A renderer with no DOM: what the canvas draws is read from its tree. */
const { createApp } = vue.createRenderer({
  patchProp: (el, key, _before, next) => {
    el.props[key] = next;
  },
  insert,
  remove: (child) => {
    child.parent?.children.splice(child.parent.children.indexOf(child), 1);
  },
  createElement: box,
  createText: (text) => ({ ...box(), text }),
  createComment: () => box(),
  setText: (node, text) => {
    node.text = text;
  },
  setElementText: (node, text) => {
    node.text = text;
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) => {
    const siblings = node.parent?.children ?? [];
    return siblings[siblings.indexOf(node) + 1] ?? null;
  },
});

const noop = () => {};
/** @param {string} key */
const key = (key) => key;
Object.assign(globalThis, {
  useToast: () => ({ add: noop }),
  useTranslation: () => ({ processI18n: key }),
  useComposedText: () => ({ processText: key }),
  useI18n: () => ({ t: key, te: () => false }),
});

/**
 * @typedef {object} Viewport
 * @property {number} x Where the origin is drawn, from the left.
 * @property {number} y Where the origin is drawn, from the top.
 * @property {number} zoom The scale, 1 at 100%.
 */

/** One node of the graph, drawn 200 by 100 at the origin. */
const FLOW_NODE = {
  id: "a",
  selected: false,
  computedPosition: { x: 0, y: 0 },
  dimensions: { width: 200, height: 100 },
};

/**
 * Mounts the graph canvas over a stand-in for DmsFlowCanvas that keeps what
 * the canvas hands it, and answers as a measured Vue Flow store would.
 * @param {Record<string, unknown>} props
 */
function mountCanvas(props) {
  /** @type {Record<string, unknown>} */
  let given = {};
  /** @type {Record<string, unknown>} */
  let listeners = {};
  /** @type {Viewport[]} */
  const viewports = [];
  const store = {
    dimensions: CANVAS,
    viewport: { x: 0, y: 0, zoom: 1 },
    findNode: (/** @type {string} */ id) =>
      id === "a" ? FLOW_NODE : undefined,
    /** @param {Viewport} next */
    setViewport: async (next) => {
      viewports.push(next);
      return true;
    },
  };
  const FlowStub = vue.defineComponent({
    inheritAttrs: false,
    setup: (_, { attrs, expose }) => {
      expose(store);
      return () => {
        given = Object.fromEntries(
          Object.entries(attrs).map(([name, value]) => [
            vue.camelize(name),
            value,
          ]),
        );
        listeners = Object.fromEntries(
          Object.entries(attrs).filter(([name]) => /^on[A-Z]/.test(name)),
        );
        return vue.h("div");
      };
    },
  });
  const Passthrough = vue.defineComponent({
    setup:
      (_, { slots }) =>
      () =>
        vue.h("div", slots.default?.()),
  });
  const app = createApp({
    render: () =>
      vue.h(component("Editor/GraphCanvas.vue"), {
        graph: {
          nodes: [{ id: "a", kind: "group", position: { x: 0, y: 0 } }],
          triggerEdges: [],
          dataEdges: [],
        },
        triggerTypes: [],
        actionTypes: [],
        dataNodeTypes: [],
        nodeKinds: [],
        coveredBy: {
          getBoundingClientRect: () => ({
            left: CANVAS.width - COVER,
            right: CANVAS.width,
            width: COVER,
          }),
        },
        ...props,
      }),
  });
  app.config.globalProperties.$t = key;
  app.config.warnHandler = noop;
  app.component("DmsFlowCanvas", FlowStub);
  for (const name of ["UIcon", "UTooltip", "USelectMenu"])
    app.component(name, Passthrough);
  app.mount(box());
  return {
    flow: () => given,
    listeners: () => listeners,
    viewports,
  };
}

/**
 * @param {unknown} value
 * @returns {value is () => unknown} Whether the value is a function.
 */
const isFunction = (value) => value instanceof Function;

/**
 * @param {unknown} value
 * @returns {() => unknown} The function the test calls.
 */
function fn(value) {
  assert.ok(isFunction(value));
  return value;
}

void test("the graph canvas leaves the toolbar to DmsFlowCanvas: the shared one stays on", () => {
  const { flow } = mountCanvas({});
  assert.notEqual(flow().controls, false);
  assert.notEqual(flow().minimap, false);
});

void test("the graph canvas hands the shared handler no wheel or pinch zoom of Vue Flow's", () => {
  const { flow } = mountCanvas({});
  for (const name of [
    "zoomOnScroll",
    "zoomOnPinch",
    "panOnScroll",
    "zoomOnDoubleClick",
    "panActivationKeyCode",
  ])
    assert.equal(flow()[name], undefined, `${name} is left to DmsFlowCanvas`);
});

void test("the toolbar shows undo and redo of an editable graph, and the canvas forwards both", () => {
  const { flow, listeners } = mountCanvas({ canUndo: true, canRedo: false });
  assert.equal(flow().canUndo, true);
  assert.equal(flow().canRedo, false);
  /** @type {string[]} */
  const emitted = [];
  const { listeners: wired } = mountCanvas({
    canUndo: true,
    onUndo: () => emitted.push("undo"),
    onRedo: () => emitted.push("redo"),
  });
  fn(wired().onUndo)();
  fn(wired().onRedo)();
  assert.deepEqual(emitted, ["undo", "redo"]);
  assert.ok(listeners().onUndo);
});

void test("a read-only graph has no history to show: undo and redo stay out of the toolbar", () => {
  const { flow } = mountCanvas({
    readOnly: true,
    canUndo: true,
    canRedo: true,
  });
  assert.equal(flow().canUndo, undefined);
  assert.equal(flow().canRedo, undefined);
});

void test("the toolbar's Fit keeps the nodes out from under the inspector", async () => {
  const { flow, viewports } = mountCanvas({});
  fn(flow().fit)();
  assert.equal(viewports.length, 1);
  const [view] = viewports;
  assert.ok(view);
  const visible = CANVAS.width - COVER;
  assert.ok(
    200 * view.zoom + view.x <= visible,
    `the right edge of the nodes is at ${200 * view.zoom + view.x}px, the inspector starts at ${visible}px`,
  );
  assert.ok(view.x >= 0);
});
