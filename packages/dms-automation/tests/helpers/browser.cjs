const { isString } = require("../../dist/types/guards.js");
const { vue } = require("../server-render.cjs");
const engine = require("../../frontend-vue/node_modules/@antelopejs/dms-frontend/templates/vue/frontend-module.ts");

/**
 * An element, text or comment the plain-object renderer draws.
 * @typedef {{
 *   type: string,
 *   props: Record<string, unknown>,
 *   children: Drawn[],
 *   parent: Drawn | null,
 *   text?: string,
 * }} Drawn
 */

/**
 * @param {string} type
 * @param {string} [text]
 * @returns {Drawn}
 */
const drawn = (type, text) => ({
  type,
  props: {},
  children: [],
  parent: null,
  text,
});
/** @param {Drawn} child */
function detach(child) {
  if (!child.parent) return;
  const siblings = child.parent.children;
  siblings.splice(siblings.indexOf(child), 1);
  child.parent = null;
}
const { createApp } = vue.createRenderer({
  createElement: (type) => drawn(type),
  createText: (text) => drawn("#text", text),
  createComment: () => drawn("#comment"),
  setText: (node, text) => {
    node.text = text;
  },
  setElementText: (node, text) => {
    node.children = [{ ...drawn("#text", text), parent: node }];
  },
  insert: (child, parent, anchor) => {
    detach(child);
    child.parent = parent;
    const at = anchor ? parent.children.indexOf(anchor) : -1;
    if (at < 0) parent.children.push(child);
    else parent.children.splice(at, 0, child);
  },
  remove: detach,
  parentNode: (node) => node.parent,
  nextSibling: (node) =>
    node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp: (node, key, _, value) => {
    node.props[key] = value;
  },
});

/** @type {Map<string, import("../../frontend-vue/node_modules/vue").Component>} */
const stubs = new Map();
/**
 * A host component as a `div` naming it, with its attributes and slots.
 * @param {string} name
 */
function stub(name) {
  if (!stubs.has(name))
    stubs.set(
      name,
      vue.defineComponent({
        name,
        inheritAttrs: false,
        setup:
          (_, { slots, attrs }) =>
          () =>
            vue.h("div", { ...attrs, "data-stub": name }, [
              slots.header?.(),
              slots.default?.(),
              slots.actions?.(),
              slots.footer?.(),
            ]),
      }),
    );
  return stubs.get(name);
}
const STUBBED = /^(Dms|U[A-Z])/;

/** The page's router, whose navigations go nowhere. */
function useDmsRouter() {
  return { push: async () => {}, replace: async () => {} };
}
Object.assign(globalThis, { useDmsRouter });

/** @param {number} ms */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Mounts `root` as the browser does once the page has hydrated: host
 * components drawn as stubs, `$t` and the composables from the globals.
 * `props` stay reactive: a test changes them as a parent would.
 * @param {unknown} root
 * @param {Record<string, unknown>} props
 */
function mount(root, props) {
  const runtime = engine.createDmsFrontendRuntime(undefined, {}, false);
  runtime.hydrating = false;
  const container = drawn("root");
  const reactiveProps = vue.shallowReactive({ ...props });
  const app = createApp({
    render: () =>
      vue.h(vue.Suspense, null, { default: () => vue.h(root, reactiveProps) }),
  });
  engine.provideDmsFrontendRuntime(app, runtime);
  const registry = app._context.components;
  app._context.components = new Proxy(registry, {
    get: (target, name) =>
      target[name] ??
      (isString(name) && STUBBED.test(name) ? stub(name) : undefined),
  });
  /** @type {unknown} */
  const translate = globalThis.useI18n().t;
  app.config.globalProperties.$t = translate;
  app.config.warnHandler = () => {};
  app.mount(container);

  /**
   * @param {(node: Drawn) => boolean} matches
   * @param {Drawn} [node]
   * @returns {Drawn[]}
   */
  const all = (matches, node = container) => [
    ...(matches(node) ? [node] : []),
    ...node.children.flatMap((child) => all(matches, child)),
  ];
  /**
   * @param {Drawn} node
   * @returns {string}
   */
  const textOf = (node) =>
    node.type === "#text"
      ? (node.text ?? "")
      : node.children.map(textOf).join(" ");
  return {
    runtime,
    props: reactiveProps,
    all,
    /** The words drawn, spaces collapsed. */
    text: (node = container) => textOf(node).replace(/\s+/g, " ").trim(),
    /**
     * The first stub of the host component `name` that `matches`.
     * @param {string} name
     * @param {(node: Drawn) => boolean} [matches]
     */
    find: (name, matches = () => true) =>
      all((node) => node.props["data-stub"] === name && matches(node))[0],
    /** Runs `refreshDmsPageData`, as the host does on a realtime event of the page. */
    refreshPage: () => app.runWithContext(() => engine.refreshDmsPageData()),
    unmount: () => app.unmount(),
  };
}

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown} Whether the value is an event handler.
 */
function isHandler(value) {
  return value instanceof Function;
}

/**
 * Calls the handler `name` a drawn node was given, as a user's event does.
 * @param {{ props: Record<string, unknown> } | undefined} node
 * @param {string} name
 * @param {...unknown} args
 */
function fire(node, name, ...args) {
  const handler = node?.props[name];
  if (!isHandler(handler)) throw new Error(`No ${name} handler`);
  return handler(...args);
}

module.exports = { fire, mount, wait };
