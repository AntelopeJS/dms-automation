require("../../../tests/helpers/frontend.cjs");
const { isCallable } = require("../../../tests/helpers/module-load.cjs");
const vue = require("vue");
const {
  createEditorContext,
} = require("../../app/build/composables/editor/useEditorContext.ts");
const {
  useGraphHistory,
} = require("../../app/build/composables/editor/useGraphHistory.ts");
const {
  useEditorLoad,
} = require("../../app/build/composables/editor/useEditorLoad.ts");
const {
  seedSubgraphPath,
  useSubgraphNavigation,
} = require("../../app/build/composables/editor/useSubgraphNavigation.ts");
const {
  useGroupEditing,
} = require("../../app/build/composables/editor/useGroupEditing.ts");
const {
  useDraftProblems,
} = require("../../app/build/composables/editor/useDraftProblems.ts");
const {
  useSavedTriggers,
} = require("../../app/build/composables/editor/useSavedTriggers.ts");
const {
  useUnsavedGuards,
} = require("../../app/build/composables/editor/useUnsavedGuards.ts");
const {
  useProcedureActions,
} = require("../../app/build/composables/editor/useProcedureActions.ts");
const {
  useBuilderSave,
} = require("../../app/build/composables/editor/useBuilderSave.ts");
const {
  useSaveAsTemplate,
} = require("../../app/build/composables/editor/useSaveAsTemplate.ts");
const {
  useForkToLocal,
} = require("../../app/build/composables/editor/useForkToLocal.ts");
const {
  useRunOverlay,
} = require("../../app/build/composables/editor/useRunOverlay.ts");
const {
  useBuilderMount,
} = require("../../app/build/composables/editor/useBuilderMount.ts");

/** Lets the promises and watchers queued so far settle. */
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await vue.nextTick();
    await new Promise((done) => setImmediate(done));
  }
}

/** A promise the test resolves or rejects when it chooses. */
function gate() {
  /** @type {(value?: unknown) => void} */
  let open = () => {};
  /** @type {(error: unknown) => void} */
  let fail = () => {};
  /** @type {Promise<unknown>} */
  const promise = new Promise((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}

/**
 * @typedef {{
 *   method?: string;
 *   body?: Record<string, unknown>;
 * }} RequestOptions
 */
/** @typedef {(url: string, options?: RequestOptions) => unknown} Server */
/**
 * @typedef {{
 *   data: import("vue").ShallowRef<unknown>;
 *   error: import("vue").Ref<unknown>;
 *   status: import("vue").Ref<string>;
 *   pending: import("vue").Ref<boolean>;
 *   refresh: () => Promise<void>;
 *   execute: () => Promise<void>;
 *   clear: () => void;
 * }} Read
 */
/**
 * @typedef {{
 *   query?: Record<string, string>;
 *   request: Server;
 *   reads?: Record<string, unknown>;
 *   useApiData?: (read: (source: unknown) => Read, request: Server) => unknown;
 * }} BuilderOptions
 */

/**
 * The host composables of the DMS, as the builder calls them, standing in
 * for the server the options describe.
 * @param {BuilderOptions} options
 */
function hostOf(options) {
  /** @type {({ url: string } & RequestOptions)[]} */
  const calls = [];
  /** @type {unknown[]} */
  const toasts = [];
  /** @type {{ error: unknown; fallbackKey?: string }[]} */
  const presented = [];
  /** @type {unknown[]} */
  const visits = [];
  /** @type {{ field: string; message: string }[]} */
  const fieldErrors = [];
  const route = vue.reactive({
    path: "/modules/automation/builder",
    query: { ...options.query },
  });
  /** @type {Server} */
  const request = (url, init) => {
    calls.push({ url, ...init });
    return Promise.resolve().then(() => options.request(url, init));
  };
  /** @param {unknown} source @returns {Read} */
  const read = (source) => {
    const url = String(vue.toValue(source));
    const found = Object.entries(options.reads ?? {}).find(([end]) =>
      url.endsWith(end),
    );
    return {
      data: vue.shallowRef(found ? found[1] : null),
      error: vue.ref(null),
      pending: vue.ref(false),
      status: vue.ref("success"),
      refresh: async () => {},
      execute: async () => {},
      clear() {},
    };
  };
  /**
   * @param {unknown} source
   * @param {unknown} handler
   */
  const keyedRead = (source, handler) => {
    const result = read(source);
    if (!isCallable(handler) || vue.toValue(source) === null) return result;
    return Object.assign(
      Promise.resolve(handler({ $authFetch: request })).then(
        (/** @type {unknown} */ value) => {
          result.data.value = value;
        },
      ),
      result,
    );
  };
  /** @param {string} key @param {Record<string, unknown>} [params] */
  const t = (key, params) =>
    params ? `${key} ${JSON.stringify(params)}` : key;
  Object.assign(globalThis, {
    useDmsRoute: () => route,
    useDmsRouter: () => ({
      replace: async (/** @type {unknown} */ to) => void visits.push(to),
      push: async () => {},
    }),
    useI18n: () => ({ t, te: () => false, locale: vue.ref("en") }),
    useRegionalFormat: () => ({ dateTimeFormat: () => ({ format: String }) }),
    useTranslation: () => ({ processI18n: String }),
    useComposedText: () => ({ processText: String }),
    useKeyboardPlatform: () => ({ formatShortcut: String }),
    useAuthFetch: () => ({ $authFetch: request }),
    useToast: () => ({
      add: (/** @type {unknown} */ toast) => toasts.push(toast),
    }),
    useConfirm: () => ({ confirm: async () => true }),
    useConfirmFrom: () => ({ confirmFrom: async () => {} }),
    useUnsavedChanges: () => {},
    useApiErrorPresenter: () => ({
      presentError: (
        /** @type {unknown} */ error,
        /** @type {{ fallbackKey?: string }} */ how,
      ) => presented.push({ error, ...how }),
      resolveError: (/** @type {unknown} */ error) => ({
        message: String(error),
        severity: "error",
      }),
    }),
    useFieldErrors: () => ({
      clear() {},
      setError: async (
        /** @type {string} */ field,
        /** @type {string} */ message,
      ) => void fieldErrors.push({ field, message }),
    }),
    describeApiError: String,
    apiErrorStatus: (/** @type {{ status?: number } | undefined} */ error) =>
      error?.status,
    navigateDms: async () => {},
    useApiData: options.useApiData
      ? options.useApiData(read, request)
      : keyedRead,
  });
  return { calls, toasts, presented, visits, fieldErrors, route };
}

/**
 * The composables after the first read, wired as GraphEditor.vue wires them.
 * @param {ReturnType<typeof createEditorContext>} ctx
 * @param {ReturnType<typeof useGraphHistory>} history
 * @param {ReturnType<typeof useEditorLoad>} load
 */
function partsOf(ctx, history, load) {
  const nav = useSubgraphNavigation(ctx, history, load);
  const groups = useGroupEditing(ctx, nav);
  const problems = useDraftProblems(ctx, history, nav);
  const triggers = useSavedTriggers(ctx, problems);
  /** @type {{ onSave: () => Promise<boolean>; onTestRun: () => Promise<void> }} */
  const later = { onSave: async () => false, onTestRun: async () => {} };
  const guards = useUnsavedGuards(ctx, history, problems, {
    onSave: () => later.onSave(),
  });
  const actions = useProcedureActions(ctx, problems, guards);
  const save = useBuilderSave(ctx, {
    history,
    problems,
    triggers,
    guards,
    later: { onTestRun: () => later.onTestRun() },
  });
  later.onSave = save.onSave;
  const saveTemplate = useSaveAsTemplate(ctx, history, nav, save);
  const fork = useForkToLocal(ctx, nav);
  const runs = useRunOverlay(ctx, history, problems, triggers, guards);
  later.onTestRun = runs.onTestRun;
  useBuilderMount(ctx, nav, problems, runs);
  return {
    nav,
    groups,
    problems,
    triggers,
    guards,
    actions,
    save,
    saveTemplate,
    fork,
    runs,
  };
}

/**
 * @typedef {{
 *   tag: string;
 *   props: Record<string, unknown>;
 *   text: string;
 *   children: Box[];
 *   parent: Box | null;
 * }} Box
 */

/** @param {string} tag @param {string} [text] @returns {Box} */
const box = (tag, text = "") => ({
  tag,
  props: {},
  text,
  children: [],
  parent: null,
});

/** @param {Box} node */
function detach(node) {
  if (node.parent)
    node.parent.children = node.parent.children.filter((c) => c !== node);
  node.parent = null;
}

/**
 * Renders into plain objects: each element keeps its props, listeners
 * included, and an unknown component renders as an element of its name.
 * @type {import("vue").RendererOptions<Box, Box>}
 */
const boxes = {
  patchProp(el, key, _before, /** @type {unknown} */ after) {
    el.props[vue.camelize(key)] = after;
  },
  insert(child, parent, anchor) {
    detach(child);
    const at = anchor ? parent.children.indexOf(anchor) : -1;
    if (at < 0) parent.children.push(child);
    else parent.children.splice(at, 0, child);
    child.parent = parent;
  },
  remove: detach,
  createElement: (tag) => box(tag),
  createText: (text) => box("#text", text),
  createComment: () => box("#comment"),
  setText(node, text) {
    node.text = text;
  },
  setElementText(el, text) {
    el.children = [];
    el.text = text;
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) =>
    node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
};
const { createApp } = vue.createRenderer(boxes);

/** @param {Box} node @returns {Box[]} The node and all below it. */
const allOf = (node) => [node, ...node.children.flatMap(allOf)];

/** @param {Box} node @returns {string} The text the node shows. */
const textOf = (node) =>
  allOf(node)
    .map((n) => n.text)
    .join(" ");

/** A component that renders all its slots: UTabs, UCard and UModal. */
const slotsInline = vue.defineComponent({
  setup:
    (_, { slots }) =>
    () =>
      Object.values(slots).flatMap((slot) => slot?.() ?? []),
});

/**
 * Mounts a component of the builder with `$t` naming the key, and the
 * components with named slots drawing all of them.
 * @param {import("vue").Component} component
 * @param {Record<string, unknown>} props
 */
function mountComponent(component, props) {
  const root = box("#root");
  const shown = vue.shallowReactive({ ...props });
  const app = createApp({ render: () => vue.h(component, shown) });
  /** @param {string} key @param {Record<string, unknown>} [params] */
  app.config.globalProperties.$t = (key, params) =>
    params ? `${key} ${JSON.stringify(params)}` : key;
  app.config.warnHandler = () => {};
  for (const name of ["UTabs", "UCard", "UModal"])
    app.component(name, slotsInline);
  app.mount(root);
  return {
    root,
    props: shown,
    /** @param {string} tag */
    all: (tag) => allOf(root).filter((n) => n.tag === tag),
    text: () => textOf(root),
    close: () => app.unmount(),
  };
}

/**
 * The builder once its first read answered: what GraphEditor.vue sets up
 * after its `await`.
 * @param {ReturnType<typeof createEditorContext>} ctx
 * @param {ReturnType<typeof useGraphHistory>} history
 * @param {ReturnType<typeof useEditorLoad>} load
 */
function opened(ctx, history, load) {
  if (ctx.editorMode.value === "template") load.openTemplate();
  else load.openRequested();
  history.initHistoryAndSaved();
  seedSubgraphPath(ctx);
  return { ...partsOf(ctx, history, load), ctx, history, load };
}

/**
 * The builder mounted on what the query names, over a server the options
 * stand in for. `close()` unmounts it, as leaving the page does.
 * @param {BuilderOptions & { install?: (app: import("vue").App) => void }} options
 */
async function openBuilder(options) {
  const host = hostOf(options);
  /** @type {(builder: ReturnType<typeof opened>) => void} */
  let ready = () => {};
  /** @type {Promise<ReturnType<typeof opened>>} */
  const built = new Promise((resolve) => {
    ready = resolve;
  });
  /**
   * @type {import("vue").ShallowRef<{
   *   ctx: ReturnType<typeof createEditorContext>;
   *   history: ReturnType<typeof useGraphHistory>;
   *   load: ReturnType<typeof useEditorLoad>;
   * } | null>}
   */
  const read = vue.shallowRef(null);
  const AfterRead = vue.defineComponent({
    setup() {
      if (read.value) {
        const { ctx, history, load } = read.value;
        ready(opened(ctx, history, load));
      }
      return () => null;
    },
  });
  const app = createApp({
    setup() {
      const ctx = createEditorContext({
        apiUrl: "/api/automation",
        runsUrl: "/r",
        traceUrl: "/t",
      });
      const history = useGraphHistory(ctx);
      const load = useEditorLoad(ctx);
      void Promise.all([load.procedureRead, load.templateRead]).then(() => {
        read.value = { ctx, history, load };
      });
      return () => (read.value ? vue.h(AfterRead) : null);
    },
  });
  app.config.warnHandler = () => {};
  options.install?.(app);
  app.mount(box("#root"));
  const builder = await built;
  return { ...host, ...builder, close: () => app.unmount() };
}

/**
 * @param {string} id
 * @param {string} [kind]
 * @param {Record<string, unknown>} [more]
 */
const step = (id, kind = "log", more = {}) => ({
  id,
  kind,
  config: {},
  position: { x: 0, y: 0 },
  ...more,
});

/**
 * @param {ReturnType<typeof step>[]} nodes
 * @param {unknown[]} [triggerEdges]
 * @param {unknown[]} [dataEdges]
 */
const graphOf = (nodes, triggerEdges = [], dataEdges = []) => ({
  nodes,
  triggerEdges,
  dataEdges,
});

/**
 * @param {string} id
 * @param {ReturnType<typeof graphOf>} graph
 */
const procedure = (id, graph) => ({
  _id: id,
  name: `Procedure ${id}`,
  description: "",
  enabled: false,
  version: 1,
  revision: 1,
  graph,
});

module.exports = {
  vue,
  box,
  boxes,
  mountComponent,
  settle,
  gate,
  openBuilder,
  step,
  graphOf,
  procedure,
};
