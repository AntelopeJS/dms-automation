const assert = require("node:assert/strict");
const { test } = require("node:test");
const { component } = require("./helpers/frontend.cjs");
const { isPropertyBag } = require("../dist/types/guards.js");

const vue = require("../frontend-vue/node_modules/vue");
const {
  renderToString,
} = require("../frontend-vue/node_modules/vue/server-renderer");

/** The translation composable, giving each text as it is. */
function keysAsText() {
  return {
    /** @param {unknown} value */
    processI18n: (value) => value,
  };
}
globalThis.useTranslation = keysAsText;
globalThis.useI18n = () => ({
  /** @param {unknown} key */
  t: (key) => key,
  te: () => false,
});
globalThis.useToast = () => ({ add() {} });
globalThis.useApiErrorPresenter = () => ({ presentError() {} });
globalThis.useRegionalFormat = () => ({
  /** @param {Intl.DateTimeFormatOptions} [options] */
  dateTimeFormat: (options) => new Intl.DateTimeFormat("en", options),
});
globalThis.useAuthFetch = () => ({ $authFetch: async () => ({}) });
globalThis.describeApiError = (e) => String(e);
globalThis.refreshPageBlocks = async () => {};

const SlotStub = vue.defineComponent({
  inheritAttrs: false,
  setup:
    (_, { slots }) =>
    () =>
      vue.h("div", [slots.default?.()]),
});
const Skeleton = vue.defineComponent({
  setup: () => () => vue.h("i", { "data-skeleton": "" }),
});
const EmptyState = vue.defineComponent({
  setup: () => () => vue.h("section", { "data-empty": "" }),
});

async function render(state) {
  globalThis.useChartFetch = () => ({
    data: vue.ref(state.data),
    isLoading: vue.ref(state.isLoading),
    error: vue.ref(null),
    refresh() {},
  });
  const app = vue.createSSRApp({
    render: () =>
      vue.h(component("AttentionList.vue"), {
        fetchUrl: "/stats/attention",
        proceduresUrl: "/procedures",
        builderUrl: "/builder",
        traceUrl: "/trace",
        apiUrl: "/api",
      }),
  });
  /** @param {unknown} key */
  app.config.globalProperties.$t = (key) => key;
  app.config.warnHandler = () => {};
  for (const name of ["DmsCardPanel", "UButton", "UTooltip", "DmsStatusPill"])
    app.component(name, SlotStub);
  app.component("USkeleton", Skeleton);
  app.component("DmsEmptyState", EmptyState);
  return renderToString(app);
}

const ROW_PADDING = /<li class="[^"]*\bpx-4 py-3\b/g;

/** @param {string} procedureId */
const row = (procedureId) => ({
  procedureId,
  name: procedureId,
  state: "degraded",
  runs: 4,
  failed: 1,
  streak: 0,
  since: null,
  lastRunId: null,
  lastFailure: null,
  recovered: true,
  armError: null,
  pausedAt: null,
  pausedBy: null,
  triggerType: null,
});

void test("needs attention: the skeleton draws two rows padded as loaded rows are", async () => {
  const loading = await render({ isLoading: true, data: null });
  assert.equal(loading.match(ROW_PADDING)?.length, 2);
  assert.equal(loading.match(/data-skeleton/g)?.length, 6);
  const loaded = await render({
    isLoading: false,
    data: { items: [row("a"), row("b")], total: 2 },
  });
  assert.equal(loaded.match(ROW_PADDING)?.length, 2);
  assert.doesNotMatch(loaded, /data-skeleton/);
});

void test("needs attention: the empty state adds no padding of its own", async () => {
  const html = await render({
    isLoading: false,
    data: { items: [], total: 0 },
  });
  assert.match(html, /<div>(?:<!--[^>]*-->)?<section data-empty/);
});

void test("needs attention: a failing procedure says why, with or without the step", async () => {
  const messages = require("../frontend-vue/i18n/locales/dms-automation-en-GB.json");
  /**
   * The English text of a `$` key, its form picked by `count`.
   * @param {string} value
   * @param {Record<string, unknown>} [params]
   */
  const english = (value, params = {}) => {
    /** @type {unknown} */
    let text = messages;
    for (const part of value.slice(1).split("."))
      text = isPropertyBag(text) ? text[part] : undefined;
    const forms = String(text).split(" | ");
    const form = forms[params.count === 1 ? 0 : forms.length - 1] ?? "";
    return form.replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  };
  globalThis.useTranslation = () => ({ processI18n: english });
  /**
   * @param {string} error
   * @param {unknown} step
   */
  const failing = (error, step) => ({
    ...row("p"),
    state: "failing",
    streak: 1,
    lastFailure: { runId: "r", startedAt: "2026-10-14T08:00:00Z", error, step },
  });
  const said = [];
  for (const [error, step] of [
    ["groups nested too deep", null],
    ["", null],
    ["", { nodeId: "n", label: "Push" }],
  ]) {
    const html = await render({
      isLoading: false,
      data: { items: [failing(error, step)], total: 1 },
    });
    said.push(html.match(/Last run failed[^<]*/)?.[0]);
  }
  globalThis.useTranslation = keysAsText;
  assert.deepEqual(said, [
    "Last run failed · groups nested too deep",
    "Last run failed",
    "Last run failed at Push",
  ]);
});
