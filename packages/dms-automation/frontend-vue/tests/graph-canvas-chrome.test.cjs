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
  /** @type {Record<string, unknown>} */
  let menu = {};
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
    setup: (_, { attrs, expose, slots }) => {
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
        return vue.h("div", slots["top-left"]?.());
      };
    },
  });
  const MenuStub = vue.defineComponent({
    inheritAttrs: false,
    setup:
      (_, { attrs }) =>
      () => {
        menu = { ...attrs };
        return vue.h("div");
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
  app.component("USelectMenu", MenuStub);
  for (const name of ["UIcon", "UTooltip"]) app.component(name, Passthrough);
  app.mount(box());
  return {
    flow: () => given,
    listeners: () => listeners,
    menu: () => menu,
    viewports,
  };
}

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown} Whether the value is a function.
 */
const isFunction = (value) => value instanceof Function;

/**
 * @param {unknown} value
 * @returns {(...args: unknown[]) => unknown} The function the test calls.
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

/**
 * @param {unknown} value
 * @returns {value is { nodes: { id: string; position: { x: number; y: number } }[] }} Whether the value holds placed nodes.
 */
const isGraph = (value) =>
  typeof value === "object" &&
  value !== null &&
  "nodes" in value &&
  Array.isArray(value.nodes);

/** @param {unknown} graph @returns {{ x: number; y: number } | undefined} Where the graph has its node. */
function positionIn(graph) {
  assert.ok(isGraph(graph));
  return graph.nodes[0]?.position;
}

void test("a drag changes the graph once, when it ends, by the last place of the node", () => {
  /** @type {unknown[]} */
  const graphs = [];
  const { listeners } = mountCanvas({
    "onUpdate:graph": (/** @type {unknown} */ graph) => graphs.push(graph),
  });
  /** @param {Record<string, unknown>} change */
  const move = (change) =>
    fn(listeners().onNodesChange)([{ id: "a", type: "position", ...change }]);
  move({ position: { x: 10, y: 5 }, dragging: true });
  move({ position: { x: 30.6, y: 12.2 }, dragging: true });
  assert.equal(graphs.length, 0);
  move({ dragging: false });
  assert.deepEqual(graphs.map(positionIn), [{ x: 31, y: 12 }]);
  move({ position: { x: 5, y: 0 }, dragging: false });
  assert.deepEqual(positionIn(graphs.at(-1)), { x: 5, y: 0 });
});

void test("a node being dragged stays under the pointer when the server's problems arrive", async () => {
  const live = vue.reactive({ issues: new Map() });
  const { flow, listeners } = mountCanvas(live);
  fn(listeners().onNodesChange)([
    {
      id: "a",
      type: "position",
      position: { x: 40, y: 20 },
      dragging: true,
    },
  ]);
  live.issues = new Map([["a", { severity: "error", message: "broken" }]]);
  await vue.nextTick();
  assert.deepEqual(positionIn({ nodes: flow().nodes }), { x: 40, y: 20 });
});

const STEP = {
  kind: "step",
  meta: {
    ui: {
      label: "Step",
      hasTriggerIn: true,
      hasMainTriggerOut: true,
      staticTriggerOuts: [],
      staticDataIns: [],
      staticDataOuts: [],
    },
  },
};

/**
 * @param {unknown} item
 * @returns {item is { label: string }} Whether the value is an entry of the menu.
 */
const isEntry = (item) =>
  typeof item === "object" &&
  item !== null &&
  "label" in item &&
  typeof item.label === "string";

/**
 * @param {unknown} value
 * @returns {value is { label: string }[][]} Whether the value is the groups of a menu.
 */
const isMenu = (value) =>
  Array.isArray(value) &&
  value.every((group) => Array.isArray(group) && group.every(isEntry));

/** @param {string} id @param {string} [label] */
const step = (id, label = id) => ({
  id,
  label,
  kind: "step",
  config: {},
  position: { x: 0, y: 0 },
});

void test("the link menu draws only the links in view, and tells steps with the same name apart", async () => {
  const { menu, listeners } = mountCanvas({
    nodeKinds: [STEP],
    graph: {
      nodes: [
        step("a"),
        step("step-0001", "Send"),
        step("step-0002", "Send"),
        step("step-0003", "Log"),
      ],
      triggerEdges: [],
      dataEdges: [],
    },
  });
  fn(listeners().onNodesChange)([{ id: "a", type: "select", selected: true }]);
  await vue.nextTick();
  fn(menu()["onUpdate:open"])(true);
  await vue.nextTick();
  const { items, virtualize } = menu();
  assert.ok(isMenu(items));
  assert.deepEqual(
    items.flat().map((item) => item.label),
    [
      "dms_automation.editor.canvas.link.next",
      "→ Send #0001",
      "→ Send #0002",
      "→ Log",
    ],
  );
  assert.equal(virtualize, "");
});

void test("the open link menu lists the links the selected step can make, none that would close a loop", async () => {
  /** @param {string} from @param {string} to */
  const edge = (from, to) => ({
    id: from + to,
    from: { node: from },
    to: { node: to },
  });
  const { menu, listeners } = mountCanvas({
    nodeKinds: [STEP],
    graph: {
      nodes: ["a", "b", "c", "d"].map((id) => step(id)),
      triggerEdges: [edge("a", "b"), edge("b", "c")],
      dataEdges: [],
    },
  });
  /** @param {string} id */
  const linksOf = async (id) => {
    fn(listeners().onNodesChange)(
      ["a", "b", "c", "d"].map((other) => ({
        id: other,
        type: "select",
        selected: other === id,
      })),
    );
    await vue.nextTick();
    fn(menu()["onUpdate:open"])(true);
    await vue.nextTick();
    const { items } = menu();
    assert.ok(isMenu(items));
    return items.flat().map((item) => item.label);
  };
  const NEXT = "dms_automation.editor.canvas.link.next";
  assert.deepEqual(await linksOf("c"), [NEXT, "→ d"]);
  assert.deepEqual(await linksOf("d"), [NEXT, "→ a", "→ b", "→ c"]);
});

void test("a click on the end of a link keeps it, and a drop of that end in empty space deletes it", () => {
  /** @type {unknown[]} */
  const graphs = [];
  const { listeners } = mountCanvas({
    graph: {
      nodes: [
        { id: "a", kind: "group", position: { x: 0, y: 0 } },
        { id: "b", kind: "group", position: { x: 300, y: 0 } },
      ],
      triggerEdges: [{ id: "e", from: { node: "a" }, to: { node: "b" } }],
      dataEdges: [],
    },
    "onUpdate:graph": (/** @type {unknown} */ graph) => graphs.push(graph),
  });
  /** @param {number} clientX @param {number} clientY */
  const at = (clientX, clientY) => ({
    edge: { id: "e" },
    event: { clientX, clientY },
  });
  fn(listeners().onEdgeUpdateStart)(at(290, 40));
  fn(listeners().onEdgeUpdateEnd)(at(292, 41));
  assert.deepEqual(graphs, []);

  fn(listeners().onEdgeUpdateStart)(at(290, 40));
  fn(listeners().onEdgeUpdateEnd)(at(250, 90));
  assert.equal(graphs.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(graphs[0])).triggerEdges, []);
});
