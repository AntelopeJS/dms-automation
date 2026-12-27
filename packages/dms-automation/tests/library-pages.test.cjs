const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { component } = require("./server-render.cjs");
const { fire, mount, wait } = require("./helpers/browser.cjs");

const API = "/api/automation";
/** @type {(url: string, options: { method?: string, body?: Record<string, unknown> }) => unknown} */
let answer = () => ({});
/** @type {Array<Record<string, unknown>>} */
let templates = [];

/**
 * @param {string} _id
 * @param {string} name
 */
const template = (_id, name) => ({
  _id,
  name,
  description: "",
  icon: "i-ph-bell",
  ports: [],
  subgraph: { nodes: [], triggerEdges: [], dataEdges: [] },
  usageCount: 0,
});

beforeEach(() => {
  templates = [template("t1", "Notify team"), template("t2", "Other")];
  answer = (url, { method, body }) => {
    if (method === "PUT")
      return { ...templates[0], ...body, name: String(body?.name).trim() };
    if (url.endsWith("/templates"))
      return structuredClone({ results: templates, total: templates.length });
    if (url.endsWith("/usages")) return { procedures: [], templates: [] };
    return [];
  };
  globalThis.useAuthFetch = () => ({
    /**
     * @param {string} url
     * @param {{ method?: string, body?: Record<string, unknown> }} [options]
     */
    $authFetch: async (url, options = {}) => answer(url, options),
  });
});

void describe("templates", () => {
  const open = async () => {
    const page = mount(component("LibraryTemplates.vue"), {
      apiUrl: API,
      builderUrl: "/b",
    });
    await wait(30);
    return page;
  };
  /** @param {ReturnType<typeof mount>} page */
  const nameField = (page) => page.find("DmsInputText");

  void test("keeps the text typed in the form when the list is read again", async () => {
    const page = await open();
    fire(nameField(page), "onUpdate:modelValue", "Notify the on-call team");
    templates[1] = template("t2", "Other, renamed elsewhere");
    await page.refreshPage();
    await wait(30);
    assert.equal(nameField(page)?.props.modelValue, "Notify the on-call team");
    page.unmount();
  });

  void test("shows the template as saved elsewhere while the form is untouched", async () => {
    const page = await open();
    templates[0] = template("t1", "Notify the team, renamed elsewhere");
    await page.refreshPage();
    await wait(30);
    assert.equal(
      nameField(page)?.props.modelValue,
      "Notify the team, renamed elsewhere",
    );
    page.unmount();
  });

  void test("shows the name as saved, its form clean, after a save", async () => {
    const page = await open();
    fire(nameField(page), "onUpdate:modelValue", "Notify the on-call team ");
    await wait(5);
    const save = page.find(
      "UButton",
      (n) => n.props.icon === "i-ph-floppy-disk",
    );
    await fire(save, "onClick");
    await wait(30);
    assert.equal(nameField(page)?.props.modelValue, "Notify the on-call team");
    assert.equal(save?.props.disabled, true);
    page.unmount();
  });
});
