const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { vue, mountComponent, settle, gate } = require("./helpers/builder.cjs");
const NewProcedureDialog =
  require("../app/components/Editor/NewProcedureDialog.vue").default;
const RunNowDialog =
  require("../app/components/Editor/RunNowDialog.vue").default;

/** @type {{ url: string; body?: unknown }[]} */
const requests = [];
/** @type {string[]} */
const fieldErrors = [];
/** @type {(url: string) => unknown} */
let respond = () => ({});

/** @param {string} url @param {{ body?: unknown }} [init] */
const $authFetch = async (url, init) => {
  requests.push({ url, body: init?.body });
  return await respond(url);
};

/**
 * `useApiData` as the DMS answers it for a read that waits for `execute()`.
 * @param {unknown} _key
 * @param {(context: { $authFetch: typeof $authFetch }) => Promise<unknown>} load
 */
function useApiData(_key, load) {
  const status = vue.ref("idle");
  /** @type {import("vue").Ref<unknown>} */
  const data = vue.ref(null);
  return {
    status,
    data,
    pending: vue.computed(() => status.value === "pending"),
    async execute() {
      status.value = "pending";
      try {
        data.value = await load({ $authFetch });
        status.value = "success";
      } catch {
        status.value = "error";
      }
    },
  };
}

beforeEach(() => {
  requests.length = 0;
  fieldErrors.length = 0;
  respond = () => ({});
  Object.assign(globalThis, {
    useApiData,
    useAuthFetch: () => ({ $authFetch }),
    useComposedText: () => ({ processText: String }),
    useI18n: () => ({ t: String }),
    useFieldErrors: () => ({
      errors: {},
      aria: () => ({}),
      errorId: String,
      clear() {},
      setError: async (/** @type {string} */ field) => fieldErrors.push(field),
      handleApiError: async () => {},
      toastError() {},
    }),
  });
});

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown} Whether the value is a listener.
 */
function isListener(value) {
  return value instanceof Function;
}

/** @param {unknown} handler @param {...unknown} args */
function call(handler, ...args) {
  assert.ok(isListener(handler), "the control listens");
  handler(...args);
}

const submitEvent = { preventDefault() {} };

/** The run now dialog, opened, once its last payload answered. */
async function openRunNow() {
  const dialog = mountComponent(RunNowDialog, {
    apiUrl: "/api",
    procedureId: "p1",
    procedureName: "Billing",
    triggers: [{ nodeId: "t", typeId: "manual", text: "Manual" }],
    open: false,
  });
  dialog.props.open = true;
  await settle();
  const code = () => dialog.all("DmsInputCode")[0]?.props ?? {};
  const run = () => dialog.all("UButton").at(-1)?.props ?? {};
  return { dialog, code, run };
}

const runsStarted = () =>
  requests.filter(({ url }) => url.endsWith("/run-now")).map((r) => r.body);

void test("a new procedure submitted twice before the server answers is created once", async () => {
  const answer = gate();
  respond = () => answer.promise;
  const dialog = mountComponent(NewProcedureDialog, {
    apiUrl: "/api",
    open: true,
  });
  call(dialog.all("DmsInputText")[0]?.props["onUpdate:modelValue"], "Billing");
  await vue.nextTick();
  const form = dialog.all("form")[0]?.props ?? {};
  call(form.onSubmit, submitEvent);
  call(form.onSubmit, submitEvent);
  assert.equal(requests.length, 1);

  answer.fail(new Error("refused"));
  await settle();
  call(form.onSubmit, submitEvent);
  assert.equal(requests.length, 2, "a refused procedure can be sent again");
  dialog.close();
});

void test("run now says the last payload could not be read, and runs no empty payload in its place", async () => {
  respond = (url) => {
    if (url.endsWith("/last-payload")) throw new Error("500");
    return { runId: "r1" };
  };
  const { dialog, code, run } = await openRunNow();
  const row = dialog
    .all("DmsFieldRow")
    .find(({ props }) => props.labelFor === "run-now-payload");
  assert.equal(row?.props.description, undefined);
  assert.ok(
    dialog
      .all("DmsNoticeBanner")
      .some(({ props }) => /payloadLoadError/.test(String(props.title))),
  );
  assert.equal(code().modelValue, "");

  call(run().onClick);
  await settle();
  assert.deepEqual(fieldErrors, ["payload"]);
  assert.deepEqual(runsStarted(), []);

  call(code()["onUpdate:modelValue"], '{"id":7}');
  await vue.nextTick();
  call(run().onClick);
  await settle();
  assert.deepEqual(runsStarted(), [{ payload: { id: 7 }, triggerNodeId: "t" }]);
  dialog.close();
});

void test("run now waits for the last payload, and offers an empty one when no call was made", async () => {
  const answer = gate();
  respond = (url) =>
    url.endsWith("/last-payload") ? answer.promise : { runId: "r1" };
  const { dialog, code, run } = await openRunNow();
  assert.equal(run().disabled, true);

  answer.open({ last: null });
  await settle();
  assert.equal(run().disabled, false);
  assert.equal(code().modelValue, "{}");
  assert.deepEqual(dialog.all("DmsNoticeBanner").length, 1);
  dialog.close();
});
